"""Infra da suíte E2E do FinançasFácil.

Sobe um servidor HTTP local na raiz do repo, abre o index.html num Chromium (Playwright) com
viewport de celular e simula o backend:
  - Supabase Auth: sessão falsa injetada no localStorage (nenhum login real).
  - Supabase REST (tabela financas): GET devolve a fixture; PATCH é capturado (= o que seria salvo).
  - Edge Functions (connect-token / sync-transactions) e o SDK do Pluggy Connect: stubs.
  - Relógio fixo em 26/11/2026 12:00 (America/Sao_Paulo) → datas e ciclos determinísticos.
Bibliotecas de CDN (supabase-js, axios, SheetJS, PDF.js) vêm da internet na 1ª execução e ficam
em tests/.cache (gitignored).
"""
import copy, datetime, functools, hashlib, http.server, json, os, re, socketserver, threading, time, traceback
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT, 'tests', '.cache')
SUPA_REF = 'wnllrhszlantunpwozhv'
USER = {'id': '00000000-0000-4000-8000-000000000001', 'email': 'teste@exemplo.com',
        'aud': 'authenticated', 'role': 'authenticated',
        'user_metadata': {'full_name': 'Usuário Teste'}, 'app_metadata': {'provider': 'google'}}
NOW = datetime.datetime(2026, 11, 26, 12, 0, 0)
MOBILE = {'width': 390, 'height': 844}


class Falha(AssertionError):
    pass


def check(cond, msg):
    if not cond:
        raise Falha(msg)


def eq(got, exp, msg):
    if got != exp:
        raise Falha('%s — esperado %r, obtido %r' % (msg, exp, got))


def brl(v):
    """Formata como o app (fmt): 'R$ 1.234,56'."""
    s = '{:,.2f}'.format(abs(v)).replace(',', '#').replace('.', ',').replace('#', '.')
    return 'R$ ' + s


# ── Servidor estático ────────────────────────────────────
class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


class _Server(socketserver.ThreadingTCPServer):
    # O app carrega index.html + core/*.js em paralelo; a fila padrão (5) recusava conexões.
    request_queue_size = 64


def start_server():
    handler = functools.partial(_Quiet, directory=ROOT)
    srv = _Server(('127.0.0.1', 0), handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d' % srv.server_address[1]


# ── Backend falso ────────────────────────────────────────
class Backend:
    """Estado do Supabase/Pluggy simulado para UM teste."""

    def __init__(self, dados, pluggy=None):
        self.dados = copy.deepcopy(dados)
        self.patches = []          # cada PATCH recebido (dict 'dados')
        self.gets = 0
        self.rev = 0               # coluna rev (o trigger real incrementa a cada UPDATE)
        self.falhar_get = False    # simula falha de rede na carga
        self.pluggy = pluggy or {'item': {'id': 'item-1', 'status': 'UPDATED', 'connector': 'Itaú'},
                                 'accounts': [], 'transactions': []}
        self.sync_calls = []
        self.pendentes = {}        # tabela pendentes: pl_id → linha
        self.falhar_pendentes = False
        self.api_clientes = []     # tabela api_clientes (chaves da API)
        self.sugestoes = []        # tabela sugestoes (propostas de clientes da API)

    def ultimo_salvo(self):
        return self.patches[-1] if self.patches else None


def _cached_fetch(route):
    url = route.request.url
    os.makedirs(CACHE_DIR, exist_ok=True)
    fn = os.path.join(CACHE_DIR, hashlib.sha1(url.encode()).hexdigest())
    if os.path.exists(fn):
        with open(fn, 'rb') as f:
            body = f.read()
        ctype = 'application/javascript'
        if os.path.exists(fn + '.type'):
            ctype = open(fn + '.type').read()
        return route.fulfill(status=200, body=body, headers={'content-type': ctype, 'access-control-allow-origin': '*'})
    resp = route.fetch()
    body = resp.body()
    if resp.status == 200:
        with open(fn, 'wb') as f:
            f.write(body)
        with open(fn + '.type', 'w') as f:
            f.write(resp.headers.get('content-type', 'application/javascript'))
    route.fulfill(response=resp, body=body)


PLUGGY_STUB = """
window.PluggyConnect=function(opts){this.opts=opts;};
window.PluggyConnect.prototype.init=function(){var o=this.opts;window.__pluggyOpts=o;
  setTimeout(function(){o.onSuccess({item:{id:'item-novo',connector:{name:'Banco Teste'}}});},50);};
"""


def install_routes(ctx, be):
    def supa(route):
        req = route.request
        url = req.url
        if '/auth/v1/' in url:
            if url.endswith('/logout') or '/logout?' in url:
                return route.fulfill(status=204, body='')
            return route.fulfill(status=200, json=USER)
        if '/rest/v1/financas' in url:
            if req.method == 'GET':
                if be.falhar_get:
                    return route.fulfill(status=500, body='')
                be.gets += 1
                if 'select=rev' in url:
                    return route.fulfill(status=200, json=[{'rev': be.rev}])
                return route.fulfill(status=200, json=[{'dados': be.dados, 'rev': be.rev}])
            if req.method == 'POST':
                return route.fulfill(status=201, body='')
            if req.method == 'PATCH':
                m = re.search(r'[?&]rev=eq\.(\d+)', url)
                if m and int(m.group(1)) != be.rev:
                    return route.fulfill(status=200, json=[])   # filtro não casou: 0 linhas
                body = json.loads(req.post_data or '{}')
                be.patches.append(body.get('dados'))
                be.dados = body.get('dados')
                be.rev += 1
                return route.fulfill(status=200, json=[{'rev': be.rev}])
        if '/rest/v1/pendentes' in url:
            from urllib.parse import unquote
            if be.falhar_pendentes:
                return route.fulfill(status=500, body='')
            if req.method == 'GET':
                rows = [r for r in be.pendentes.values() if not ('resolvido_em=is.null' in url and r.get('resolvido_em'))]
                rows.sort(key=lambda r: r['_ordem'])
                campos = re.search(r'select=([^&]+)', url).group(1).split(',')
                return route.fulfill(status=200, json=[{k: r.get(k) for k in campos} for r in rows])
            if req.method == 'POST':
                for r in json.loads(req.post_data or '[]'):
                    if r['pl_id'] not in be.pendentes:   # resolution=ignore-duplicates
                        be.pendentes[r['pl_id']] = dict(r, resolvido_em=None, _ordem=len(be.pendentes))
                return route.fulfill(status=201, body='')
            if req.method == 'PATCH':
                ids = re.findall(r'"([^"]+)"', unquote(re.search(r'pl_id=in\.\(([^)]*)\)', unquote(url)).group(1)))
                body = json.loads(req.post_data or '{}')
                for i in ids:
                    if i in be.pendentes:
                        be.pendentes[i].update(body)
                return route.fulfill(status=204, body='')
        if '/rest/v1/sugestoes' in url:
            if req.method == 'GET':
                return route.fulfill(status=200, json=[x for x in be.sugestoes if not ('status=eq.aberta' in url and x['status'] != 'aberta')])
            if req.method == 'PATCH':
                sid = re.search(r'[?&]id=eq\.([^&]+)', url).group(1)
                for x in be.sugestoes:
                    if x['id'] == sid:
                        x.update(json.loads(req.post_data or '{}'))
                return route.fulfill(status=204, body='')
        if '/rest/v1/api_clientes' in url:
            if req.method == 'GET':
                return route.fulfill(status=200, json=[{k: v for k, v in c.items() if k != 'token_hash'} for c in be.api_clientes])
            if req.method == 'POST':
                c = json.loads(req.post_data or '{}')
                be.api_clientes.append(dict(c, id='k%d' % (len(be.api_clientes) + 1), criado_em='2026-11-26T12:00:00Z', ultimo_uso=None, revogado_em=None))
                return route.fulfill(status=201, body='')
            if req.method == 'PATCH':
                cid = re.search(r'[?&]id=eq\.([^&]+)', url).group(1)
                for c in be.api_clientes:
                    if c['id'] == cid:
                        c.update(json.loads(req.post_data or '{}'))
                return route.fulfill(status=204, body='')
        if '/functions/v1/connect-token' in url:
            return route.fulfill(status=200, json={'accessToken': 'tok-teste'})
        if '/functions/v1/sync-transactions' in url:
            body = json.loads(req.post_data or '{}')
            be.sync_calls.append(body)
            p = be.pluggy
            accs = p['accounts']
            if body.get('accountsOnly'):
                return route.fulfill(status=200, json={'item': p['item'], 'accounts': accs})
            ids = body.get('accountIds')
            txs = [t for t in p['transactions'] if not ids or t['accountId'] in ids]
            if body.get('from'):
                txs = [t for t in txs if t['date'] >= body['from']]
            return route.fulfill(status=200, json={'item': p['item'], 'accounts': [a for a in accs if not ids or a['id'] in ids],
                                                   'transactions': txs, 'from': body.get('from')})
        return route.fulfill(status=404, body='')

    ctx.route(re.compile(r'https://%s\.supabase\.co/.*' % SUPA_REF), supa)
    ctx.route(re.compile(r'https://cdn\.pluggy\.ai/.*'),
              lambda r: r.fulfill(status=200, body=PLUGGY_STUB, headers={'content-type': 'application/javascript'}))
    ctx.route(re.compile(r'https://(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com)/.*'), _cached_fetch)


SESSION_JS = """
(function(){
  try{
    var s={access_token:'tok-acesso',token_type:'bearer',expires_in:3600,expires_at:4102444800,
           refresh_token:'tok-refresh',user:%s};
    localStorage.setItem('sb-%s-auth-token',JSON.stringify(s));
  }catch(e){}
})();
"""


# ── App (página) ─────────────────────────────────────────
class App:
    def __init__(self, page, be, base, errors):
        self.page = page
        self.be = be
        self.base = base
        self.errors = errors

    # navegação / leitura
    def abrir(self, path='index.html'):
        self.page.goto('%s/%s' % (self.base, path))
        self.page.wait_for_selector('#app-screen', state='visible', timeout=15000)
        self.page.wait_for_function("document.getElementById('mlabel').textContent.length>0", timeout=15000)
        self.aguardar_salvo()
        return self

    def nav(self, pg):
        self.page.click('.nav .nb[data-pg="%s"]' % pg)
        self.page.wait_for_selector('#pg-%s.on' % pg)

    def texto(self, sel):
        return self.page.inner_text(sel).replace('\xa0', ' ')

    def visivel(self, sel):
        return self.page.is_visible(sel)

    def toast(self):
        self.page.wait_for_selector('#toast', state='visible', timeout=5000)
        return self.texto('#toast')

    def esperar_toast(self, trecho, timeout=6000):
        self.page.wait_for_function(
            "t=>{var e=document.getElementById('toast');return e&&e.style.display!=='none'&&e.textContent.indexOf(t)>=0}",
            arg=trecho, timeout=timeout)

    def modal(self, mid):
        return self.page.evaluate("id=>document.getElementById(id).classList.contains('on')", mid)

    def esperar_modal(self, mid, aberto=True, timeout=8000):
        self.page.wait_for_function("([id,a])=>document.getElementById(id).classList.contains('on')===a",
                                    arg=[mid, aberto], timeout=timeout)

    def db(self):
        return self.page.evaluate('JSON.parse(JSON.stringify(db))')

    def js(self, expr, arg=None):
        return self.page.evaluate(expr, arg) if arg is not None else self.page.evaluate(expr)

    def aguardar_salvo(self, timeout=6):
        """Espera o PATCH do init (salvar() pós-carga) chegar ao backend falso."""
        fim = time.time() + timeout
        while time.time() < fim and not self.be.patches:
            self.page.wait_for_timeout(100)

    def salvo(self):
        """Espera o debounce do salvar() (800ms) + PATCH e devolve o db como foi gravado na nuvem falsa."""
        self.page.wait_for_timeout(950)
        self.page.wait_for_function('document.getElementById("saving-indicator").style.display!=="inline"', timeout=5000)
        self.page.wait_for_timeout(100)
        return self.be.ultimo_salvo()

    def confirmar(self, botao='Confirmar'):
        self.esperar_modal('ov-confirm')
        if botao == 'Confirmar':
            self.page.click('#ov-confirm .dbtn >> nth=0')
        else:
            self.page.click('#confirm-btn2')
        self.esperar_modal('ov-confirm', False)

    def upload(self, input_sel, nome, conteudo, mime='text/csv'):
        if isinstance(conteudo, str):
            conteudo = conteudo.encode('utf-8')
        self.page.set_input_files(input_sel, files=[{'name': nome, 'mimeType': mime, 'buffer': conteudo}])

    def mes_label(self):
        return self.texto('#mlabel')

    def ir_mes(self, delta):
        for _ in range(abs(delta)):
            self.page.click('#mnext' if delta > 0 else '#mprev')


# ── Runner ───────────────────────────────────────────────
TESTS = []


def teste(area, nome, **opts):
    def deco(fn):
        TESTS.append({'area': area, 'nome': nome, 'fn': fn, 'opts': opts})
        return fn
    return deco


def rodar(filtro=None, headed=False, parar=False):
    srv, base = start_server()
    resultados = []
    t0 = time.time()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=not headed)
        for t in TESTS:
            nome = '%s › %s' % (t['area'], t['nome'])
            if filtro and filtro.lower() not in nome.lower():
                continue
            o = t['opts']
            from fixtures import base_db  # noqa
            dados = o.get('dados')
            dados = dados() if callable(dados) else (dados if dados is not None else base_db())
            be = Backend(dados, o.get('pluggy')() if callable(o.get('pluggy')) else o.get('pluggy'))
            vp = o.get('viewport', MOBILE)
            ctx = browser.new_context(viewport=vp, is_mobile=vp['width'] < 768, has_touch=vp['width'] < 768,
                                      timezone_id='America/Sao_Paulo', locale='pt-BR',
                                      service_workers='block', accept_downloads=True)
            install_routes(ctx, be)
            if o.get('logado', True):
                ctx.add_init_script(SESSION_JS % (json.dumps(USER), SUPA_REF))
            page = ctx.new_page()
            page.clock.set_fixed_time(NOW)
            errors = []
            page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
            page.on('console', lambda m: errors.append('console.error: %s' % m.text)
                    if m.type == 'error' and not re.search(r'favicon|manifest|404|Failed to load resource|ServiceWorker', m.text) else None)
            page.on('dialog', lambda d: d.accept(o.get('prompt', '')) if d.type == 'prompt' else d.accept())
            app = App(page, be, base, errors)
            st = time.time()
            try:
                t['fn'](app)
                if errors:
                    raise Falha('Erro de JavaScript na página: ' + ' | '.join(errors[:3]))
                resultados.append((nome, True, '', time.time() - st))
                print('  ✓ %s' % nome, flush=True)
            except Exception as e:
                msg = str(e) if isinstance(e, Falha) else '%s: %s' % (type(e).__name__, str(e).split('\n')[0])
                if not isinstance(e, Falha):
                    tb = traceback.extract_tb(e.__traceback__)
                    linha = [f for f in tb if 'tests/' in f.filename]
                    if linha:
                        msg += ' (%s:%d)' % (os.path.basename(linha[-1].filename), linha[-1].lineno)
                shot = os.path.join(CACHE_DIR, 'falha-%d.png' % len(resultados))
                try:
                    os.makedirs(CACHE_DIR, exist_ok=True)
                    page.screenshot(path=shot)
                    msg += '\n      screenshot: ' + shot
                except Exception:
                    pass
                resultados.append((nome, False, msg, time.time() - st))
                print('  ✗ %s\n      %s' % (nome, msg), flush=True)
                if parar:
                    ctx.close()
                    break
            ctx.close()
        browser.close()
    srv.shutdown()
    ok = sum(1 for r in resultados if r[1])
    print('\n%d/%d testes passaram em %.0fs' % (ok, len(resultados), time.time() - t0))
    falhas = [r for r in resultados if not r[1]]
    if falhas:
        print('\nFALHAS:')
        for r in falhas:
            print('  ✗ %s\n      %s' % (r[0], r[2]))
    return not falhas
