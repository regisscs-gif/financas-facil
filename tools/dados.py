"""Acesso direto aos dados de produção (tabela financas) para correções — Fase 2.

Fluxo (sempre nesta ordem; nada é gravado sem `enviar`):
  python3 tools/dados.py contas                       # contas, rev, última gravação
  python3 tools/dados.py baixar regis                 # baixa → tools/.dados/regis.base.json (+ rev)
  python3 tools/dados.py aplicar regis correcao.js    # roda a correção COM O CÓDIGO DO APP, mostra o diff
  python3 tools/dados.py diff regis                   # mostra de novo o diff base → novo
  python3 tools/dados.py enviar regis -m "o que mudou" # grava (só se a nuvem não mudou desde o baixar)
  python3 tools/dados.py historico regis              # versões guardadas em financas_hist
  python3 tools/dados.py restaurar regis <id>         # volta a uma versão do histórico (prepara p/ enviar)

<conta> = trecho do e-mail (ex.: regis, carla). Acesso via `supabase db query --linked` (CLI já
logado; nenhuma chave no repo). Dados baixados ficam em tools/.dados/ (gitignored) — nunca commitar.

O arquivo da correção é JavaScript executado DENTRO do app (index.html local, Supabase simulado,
relógio real), com acesso a `db` e a todas as funções do app (syncFaturas, regraKey, reescreverCat…).
Pode `return` um relatório (qualquer valor JSON). `aplicar` encadeia: parte do .novo.json se existir
(use --do-zero para recomeçar do base). syncFaturas() é chamado ao final automaticamente.

`enviar` grava com o filtro rev=<baixado>: se o app (ou outro aparelho) gravou depois do `baixar`,
recusa — baixe de novo e reaplique. Antes de gravar, guarda a versão atual em financas_hist e
acrescenta {ts,desc} em db.ajustesExternos (o app mostra no Log de atividade).
"""
import argparse, datetime, json, os, secrets, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(ROOT, 'tools', '.dados')
sys.path.insert(0, os.path.join(ROOT, 'tests'))


# ── Supabase (CLI) ───────────────────────────────────────
def sql(query):
    """Executa SQL no projeto linkado e devolve as linhas (list[dict])."""
    with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False, encoding='utf8') as f:
        f.write(query)
        fn = f.name
    try:
        r = subprocess.run(['supabase', 'db', 'query', '--linked', '-o', 'json', '-f', fn],
                           cwd=ROOT, capture_output=True, text=True)
    finally:
        os.unlink(fn)
    if r.returncode != 0:
        sys.exit('Erro no Supabase: ' + (r.stderr or r.stdout).strip()[-800:])
    out = r.stdout[r.stdout.index('{'):]
    return json.loads(out).get('rows', [])


def lit(s):
    return "'" + str(s).replace("'", "''") + "'"


def conta(trecho):
    rows = sql("select f.user_id, u.email, f.rev, f.updated_at from financas f join auth.users u on u.id=f.user_id "
               "where u.email ilike %s" % lit('%' + trecho + '%'))
    if len(rows) != 1:
        sys.exit('"%s" casa com %d contas — seja mais específico.' % (trecho, len(rows)))
    return rows[0]


def arq(nome, tipo):
    return os.path.join(DIR, '%s.%s.json' % (nome, tipo))


def ler(fn):
    with open(fn, encoding='utf8') as f:
        return json.load(f)


def gravar(fn, obj):
    os.makedirs(DIR, exist_ok=True)
    with open(fn, 'w', encoding='utf8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


# ── Diff ─────────────────────────────────────────────────
def _rot(x):
    if isinstance(x, dict):
        return ' · '.join(str(x.get(k)) for k in ('data', 'desc', 'val', 'cat', 'mk', 'ini', 'nome') if x.get(k) not in (None, ''))
    return json.dumps(x, ensure_ascii=False)[:90]


def diff(a, b, limite=40):
    linhas = []
    for k in sorted(set(a) | set(b)):
        va, vb = a.get(k), b.get(k)
        if va == vb:
            continue
        if isinstance(va, list) and isinstance(vb, list) and all(isinstance(x, dict) and 'id' in x for x in va + vb):
            ia, ib = {x['id']: x for x in va}, {x['id']: x for x in vb}
            if k == 'lancs':  # faturas (sub='fat') são derivadas: resume
                fa = sum(1 for x in va if x.get('sub') == 'fat')
                ia = {i: x for i, x in ia.items() if x.get('sub') != 'fat'}
                ib = {i: x for i, x in ib.items() if x.get('sub') != 'fat'}
            add = [ib[i] for i in ib if i not in ia]
            rem = [ia[i] for i in ia if i not in ib]
            mud = [(ia[i], ib[i]) for i in ia if i in ib and ia[i] != ib[i]]
            if not (add or rem or mud):
                linhas.append('%s: só faturas recalculadas' % k)
                continue
            linhas.append('%s: %d → %d  (+%d −%d ~%d)' % (k, len(va), len(vb), len(add), len(rem), len(mud)))
            for x in add[:limite]:
                linhas.append('   + #%s %s' % (x['id'], _rot(x)))
            for x in rem[:limite]:
                linhas.append('   − #%s %s' % (x['id'], _rot(x)))
            for x, y in mud[:limite]:
                campos = ', '.join('%s: %s → %s' % (c, json.dumps(x.get(c), ensure_ascii=False), json.dumps(y.get(c), ensure_ascii=False))
                                   for c in sorted(set(x) | set(y)) if x.get(c) != y.get(c))
                linhas.append('   ~ #%s %s | %s' % (x['id'], _rot(x), campos))
            if max(len(add), len(rem), len(mud)) > limite:
                linhas.append('   … (lista truncada em %d por tipo)' % limite)
        elif isinstance(va, dict) and isinstance(vb, dict):
            for c in sorted(set(va) | set(vb)):
                if va.get(c) != vb.get(c):
                    linhas.append('%s.%s: %s → %s' % (k, c, json.dumps(va.get(c), ensure_ascii=False)[:120],
                                                     json.dumps(vb.get(c), ensure_ascii=False)[:120]))
        else:
            linhas.append('%s: %s → %s' % (k, json.dumps(va, ensure_ascii=False)[:120], json.dumps(vb, ensure_ascii=False)[:120]))
    return linhas or ['(sem diferenças)']


# ── Rodar o app local com os dados ───────────────────────
TOTAIS = """()=>{var o={},h=new Date();for(var i=-12;i<=2;i++){var d=new Date(h.getFullYear(),h.getMonth()+i,1),m=d.getMonth(),y=d.getFullYear();
  o[mesKey(m,y)]=[Math.round(somaR(m,y)*100)/100,Math.round(somaE(m,y)*100)/100];}return o;}"""


def rodar_app(dados, js=None):
    """Abre o index.html local com `dados` (Supabase simulado), roda `js` e devolve (db, relatório, totais antes, depois)."""
    import harness
    from playwright.sync_api import sync_playwright
    srv, base = harness.start_server()
    be = harness.Backend(dados)
    try:
        with sync_playwright() as pw:
            br = pw.chromium.launch()
            ctx = br.new_context(viewport=harness.MOBILE, timezone_id='America/Sao_Paulo', locale='pt-BR',
                                 service_workers='block')
            harness.install_routes(ctx, be)
            ctx.add_init_script(harness.SESSION_JS % (json.dumps(harness.USER), harness.SUPA_REF))
            page = ctx.new_page()
            erros = []
            page.on('pageerror', lambda e: erros.append(str(e)))
            app = harness.App(page, be, base, erros)
            app.abrir()
            antes = app.js(TOTAIS)
            rel = None
            if js:
                rel = page.evaluate('()=>{var __r=(function(){\n' + js + '\n})();syncFaturas();return __r===undefined?null:__r;}')
            depois = app.js(TOTAIS)
            db = app.db()
            br.close()
    finally:
        srv.shutdown()
    if erros:
        sys.exit('Erro de JavaScript no app: ' + ' | '.join(erros[:3]))
    return db, rel, antes, depois


def mostrar_totais(antes, depois):
    mud = [k for k in antes if antes[k] != depois.get(k)]
    if not mud:
        print('\nTotais por ciclo (receita/despesa): nenhum mês muda.')
        return
    print('\nTotais por ciclo que mudam (receita / despesa):')
    for k in mud:
        (r0, e0), (r1, e1) = antes[k], depois[k]
        print('   %s  receita %s → %s   despesa %s → %s' % (k, r0, r1, e0, e1))


# ── Comandos ─────────────────────────────────────────────
def cmd_contas(_):
    for r in sql("select u.email, f.rev, f.updated_at, pg_column_size(f.dados) tam, "
                 "(select count(*) from financas_hist h where h.user_id=f.user_id) hist "
                 "from financas f join auth.users u on u.id=f.user_id order by u.email"):
        print('%-36s rev %-4s gravado %s  %5.0f KB  %s versões no histórico' % (r['email'], r['rev'], r['updated_at'][:19], r['tam'] / 1024, r['hist']))


def cmd_baixar(a):
    c = conta(a.conta)
    rows = sql('select dados, rev from financas where user_id=%s' % lit(c['user_id']))
    gravar(arq(a.conta, 'base'), rows[0]['dados'])
    gravar(arq(a.conta, 'meta'), {'user_id': c['user_id'], 'email': c['email'], 'rev': rows[0]['rev'],
                                  'baixado_em': datetime.datetime.now().isoformat(timespec='seconds')})
    if os.path.exists(arq(a.conta, 'novo')):
        os.unlink(arq(a.conta, 'novo'))
    d = rows[0]['dados']
    print('✓ %s · rev %s · %d lançamentos, %d de cartão, %d fixos → %s' % (
        c['email'], rows[0]['rev'], len(d.get('lancs', [])), len(d.get('ccLancs', [])), len(d.get('fixos', [])), arq(a.conta, 'base')))


def cmd_aplicar(a):
    base = arq(a.conta, 'base')
    if not os.path.exists(base):
        sys.exit('Rode antes: tools/dados.py baixar ' + a.conta)
    novo = arq(a.conta, 'novo')
    origem = novo if (os.path.exists(novo) and not a.do_zero) else base
    with open(a.script, encoding='utf8') as f:
        js = f.read()
    db, rel, antes, depois = rodar_app(ler(origem), js)
    gravar(novo, db)
    if rel is not None:
        print('Relatório da correção:\n' + json.dumps(rel, ensure_ascii=False, indent=1))
    print('\nDiff base → novo%s:' % (' (encadeado sobre o novo anterior)' if origem == novo else ''))
    print('\n'.join(diff(ler(base), db)))
    mostrar_totais(antes, depois)
    print('\nNada foi gravado na nuvem. Para gravar: tools/dados.py enviar %s -m "..."' % a.conta)


def cmd_diff(a):
    base, novo = ler(arq(a.conta, 'base')), ler(arq(a.conta, 'novo'))
    print('\n'.join(diff(base, novo, limite=10 ** 6)))
    if a.totais:
        _, _, t0, _ = rodar_app(base)
        _, _, t1, _ = rodar_app(novo)
        mostrar_totais(t0, t1)


def cmd_enviar(a):
    meta = ler(arq(a.conta, 'meta'))
    novo = ler(arq(a.conta, 'novo'))
    atual = sql('select rev from financas where user_id=%s' % lit(meta['user_id']))[0]['rev']
    if atual != meta['rev']:
        sys.exit('✗ A nuvem mudou desde o download (rev %s → %s). Rode baixar e aplicar de novo.' % (meta['rev'], atual))
    ts = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
    novo['ajustesExternos'] = (novo.get('ajustesExternos') or [])[-49:] + [{'ts': ts, 'desc': a.m}]
    corpo = json.dumps(novo, ensure_ascii=False, separators=(',', ':'))
    tag = '$j' + secrets.token_hex(6) + '$'
    if tag in corpo:
        sys.exit('colisão improvável de delimitador — rode de novo')
    uid, rev = lit(meta['user_id']), int(meta['rev'])
    rows = sql("with snap as (insert into financas_hist (user_id, rev, dados) "
               "select user_id, rev, dados from financas where user_id=%s and rev=%d returning id) "
               "update financas set dados=%s%s%s::jsonb, updated_at=now() where user_id=%s and rev=%d "
               "returning rev, (select id from snap) snap" % (uid, rev, tag, corpo, tag, uid, rev))
    if not rows:
        sys.exit('✗ Não gravou: a nuvem mudou neste instante. Rode baixar e aplicar de novo.')
    gravar(arq(a.conta, 'base'), novo)
    os.unlink(arq(a.conta, 'novo'))
    meta['rev'] = rows[0]['rev']
    gravar(arq(a.conta, 'meta'), meta)
    print('✓ Gravado para %s · rev %s → %s · versão anterior guardada no histórico (#%s).' % (meta['email'], rev, rows[0]['rev'], rows[0]['snap']))
    print('  Desfazer: tools/dados.py restaurar %s %s  e depois  enviar' % (a.conta, rows[0]['snap']))


def cmd_historico(a):
    c = conta(a.conta)
    for r in sql("select id, rev, salvo_em, jsonb_array_length(dados->'lancs') nl, "
                 "dados->'ajustesExternos'->-1->>'desc' ult from financas_hist where user_id=%s order by salvo_em desc limit 40" % lit(c['user_id'])):
        print('#%-5s rev %-4s %s  %4s lançamentos  %s' % (r['id'], r['rev'], r['salvo_em'][:19], r['nl'], ('(após: ' + r['ult'] + ')') if r['ult'] else ''))


def cmd_restaurar(a):
    c = conta(a.conta)
    rows = sql('select dados, salvo_em from financas_hist where user_id=%s and id=%d' % (lit(c['user_id']), int(a.id)))
    if not rows:
        sys.exit('Versão #%s não encontrada para %s.' % (a.id, c['email']))
    cmd_baixar(a)
    gravar(arq(a.conta, 'novo'), rows[0]['dados'])
    print('Versão #%s (%s) preparada. Diff atual → versão restaurada:' % (a.id, rows[0]['salvo_em'][:19]))
    print('\n'.join(diff(ler(arq(a.conta, 'base')), rows[0]['dados'])))
    print('\nPara gravar: tools/dados.py enviar %s -m "restaura versão #%s"' % (a.conta, a.id))


def main():
    p = argparse.ArgumentParser(description='Correções diretas nos dados de produção (ver docstring).')
    sp = p.add_subparsers(dest='cmd', required=True)
    sp.add_parser('contas')
    for n in ('baixar', 'historico'):
        sp.add_parser(n).add_argument('conta')
    x = sp.add_parser('aplicar')
    x.add_argument('conta'); x.add_argument('script'); x.add_argument('--do-zero', action='store_true')
    x = sp.add_parser('diff')
    x.add_argument('conta'); x.add_argument('--totais', action='store_true')
    x = sp.add_parser('enviar')
    x.add_argument('conta'); x.add_argument('-m', required=True, help='descrição do ajuste (aparece no Log do app)')
    x = sp.add_parser('restaurar')
    x.add_argument('conta'); x.add_argument('id')
    a = p.parse_args()
    globals()['cmd_' + a.cmd](a)


if __name__ == '__main__':
    main()
