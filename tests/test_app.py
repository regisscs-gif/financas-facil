"""Casos de teste E2E — cada um age como um usuário (toca, digita, escolhe arquivo) e confere
a tela e o que foi gravado no Supabase (falso). Organizados pelas seções do CLAUDE.md."""
import io, json, re
from harness import teste, check, eq, brl
import fixtures as fx


# ── helpers de interação ─────────────────────────────────
def novo_lanc(app, desc, val, data=None, tipo='e', cat=None, parcelas=None):
    app.nav('lanc')
    app.page.click('#fab')
    app.page.wait_for_selector('#fab-menu', state='visible')
    app.page.click('#fab-menu button >> nth=1')  # "Novo lançamento"
    app.esperar_modal('ov-lanc')
    app.page.click('#tb-r' if tipo == 'r' else '#tb-e')
    app.page.fill('#f-desc', desc)
    app.page.fill('#f-val', str(val))
    if data:
        app.page.fill('#f-data', data)
    if cat:
        app.page.select_option('#f-cat', cat)
    if parcelas:
        app.page.select_option('#f-sub', 'pa')
        app.page.fill('#f-np', str(parcelas))
    app.page.click('#ov-lanc .sbtn')


def linha(app, container, texto):
    return app.page.locator('%s .it' % container, has_text=texto)


def abrir_importar(app):
    app.nav('lanc')
    app.page.click('#fab')
    app.page.click('#fab-menu button >> nth=0')  # "Importar"
    app.esperar_modal('ov-import-select')


def escolher_arquivo(app, clicar, nome, conteudo, mime='text/csv'):
    if isinstance(conteudo, str):
        conteudo = conteudo.encode('utf-8')
    with app.page.expect_file_chooser() as fc:
        clicar()
    fc.value.set_files(files=[{'name': nome, 'mimeType': mime, 'buffer': conteudo}])


def importar_extrato(app, nome, conteudo, mime='text/csv'):
    abrir_importar(app)
    escolher_arquivo(app, lambda: app.page.click('#import-sel-content label[for="extrato-file-input"]'), nome, conteudo, mime)
    app.esperar_modal('ov-import-extrato', timeout=20000)


def importar_cartao(app, nome, conteudo, mime='text/csv', idx=0):
    abrir_importar(app)
    escolher_arquivo(app, lambda: app.page.click('#import-sel-content button:has-text("Selecionar arquivo") >> nth=%d' % idx),
                     nome, conteudo, mime)


def xlsx(rows):
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    for r in rows:
        ws.append(r)
    b = io.BytesIO()
    wb.save(b)
    return b.getvalue()


def pdf_de_html(app, html):
    p = app.page.context.new_page()
    p.set_content('<html><body style="font-family:Arial;font-size:11px;margin:20px">%s</body></html>' % html)
    pdf = p.pdf(format='A4')
    p.close()
    return pdf


def abrir_pdf_fatura(app, nome, pdf):
    app.esperar_modal('ov-pdf-pass')
    app.page.fill('#pdf-pass-inp', '12345678900')
    app.page.click('#ov-pdf-pass .sbtn')


def abrir_cartao(app, nome='Nubank'):
    app.nav('cc')
    app.page.click('.cc-card:has-text("%s")' % nome)
    app.page.wait_for_selector('#cc-fatura-wrap', state='visible')


def sincronizar(app):
    app.nav('cfg')
    app.page.click('button:has-text("Sincronizar transações")')


# ═════════════════════════════════════════════════════════
# INFRA / SHELL
# ═════════════════════════════════════════════════════════
@teste('Infra', 'tela de login sem sessão', logado=False)
def t_login(app):
    app.page.goto(app.base + '/index.html')
    app.page.wait_for_selector('#login-screen', state='visible')
    check(app.page.is_visible('text=Entrar com Google'), 'botão de login ausente')
    check(not app.visivel('#app-screen'), 'app visível sem login')


@teste('Infra', 'carrega dados, mostra versão e versão do SW bate')
def t_load(app):
    app.abrir()
    check(app.be.gets >= 1, 'não buscou dados no Supabase')
    eq(app.mes_label(), 'Novembro 2026', 'mês inicial')
    import os, re
    from harness import ROOT
    html = open(os.path.join(ROOT, 'index.html'), encoding='utf8').read()
    sw = open(os.path.join(ROOT, 'sw.js'), encoding='utf8').read()
    v = re.search(r"APP_VERSION = '([^']+)'", html).group(1)
    c = re.search(r"CACHE = '([^']+)'", sw).group(1)
    eq(c, 'ff-' + v, 'CACHE do sw.js deve acompanhar APP_VERSION')
    eq(app.texto('#app-version'), v, 'versão exibida no header')
    eq(app.texto('#user-name'), 'Usuário Teste', 'nome no menu do usuário')


@teste('Infra', 'nunca salva antes de carregar; um PATCH por rajada de mudanças')
def t_save_guard(app):
    app.abrir()
    check(app.be.patches, 'init deveria salvar após carregar')
    eq(app.be.patches[0]['lancs'][0]['desc'], 'Mercado', 'primeiro save já contém os dados carregados (não o db vazio)')
    n = len(app.be.patches)
    app.js("()=>{db.lancs[0].desc='A';salvar();db.lancs[0].desc='B';salvar();db.lancs[0].desc='C';salvar();}")
    d = app.salvo()
    eq(len(app.be.patches), n + 1, 'debounce deveria agrupar 3 salvar() em 1 PATCH')
    eq(d['lancs'][0]['desc'], 'C', 'PATCH com o estado final')


def _gravacao_externa(app, desc):
    """Simula outro aparelho / script gravando na nuvem (o trigger real incrementa rev)."""
    import copy
    d = copy.deepcopy(app.be.dados)
    d['lancs'][0]['desc'] = desc
    app.be.dados = d
    app.be.rev += 1


@teste('Infra', 'conflito: nuvem mudou em outro lugar → recarrega em vez de sobrescrever')
def t_save_conflito(app):
    app.abrir()
    _gravacao_externa(app, 'Externo')
    n = len(app.be.patches)
    app.js("()=>{db.lancs[0].desc='Local';db.campoSoLocal={x:1};salvar();}")
    app.esperar_toast('alterados em outro lugar')
    eq(app.js('()=>db.campoSoLocal'), None, 'recarrega sobre um db limpo: nada da alteração descartada sobrevive')
    eq(len(app.be.patches), n, 'não gravou por cima da versão mais nova')
    eq(app.be.dados['lancs'][0]['desc'], 'Externo', 'nuvem intacta')
    eq(app.db()['lancs'][0]['desc'], 'Externo', 'app recarregou a versão da nuvem')
    rev = app.be.rev
    app.js("()=>{db.lancs[0].desc='Depois';salvar();}")
    d = app.salvo()
    eq(d['lancs'][0]['desc'], 'Depois', 'próxima alteração grava normalmente')
    eq(app.be.rev, rev + 1, 'rev avançou')
    eq(app.js('()=>dbRev'), app.be.rev, 'app acompanha o rev devolvido')


@teste('Infra', 'gravações em sequência rápida não geram conflito falso')
def t_save_serial(app):
    app.abrir()
    n = len(app.be.patches)
    app.js("()=>{db.lancs[0].desc='X';salvarNuvem();db.lancs[0].desc='Y';salvarNuvem();}")
    app.page.wait_for_function('()=>!salvando&&!salvarPend', timeout=5000)
    eq(len(app.be.patches), n + 2, 'a 2ª gravação esperou a 1ª e usou o rev novo')
    eq(app.be.dados['lancs'][0]['desc'], 'Y', 'estado final gravado')
    check('outro lugar' not in app.texto('#toast'), 'sem aviso de conflito')


@teste('Infra', 'ao voltar para o app, recarrega se a nuvem tem versão mais nova')
def t_save_visibilidade(app):
    app.abrir()
    app.nav('lanc')
    _gravacao_externa(app, 'Mercado editado fora')
    app.js("()=>document.dispatchEvent(new Event('visibilitychange'))")
    app.esperar_toast('Dados atualizados')
    check(linha(app, '#pg-lanc', 'Mercado editado fora').count() == 1, 'lista mostra o dado novo')
    n = len(app.be.patches)
    app.js("()=>{ultVerifNuvem=0;document.dispatchEvent(new Event('visibilitychange'));}")
    app.page.wait_for_timeout(500)
    eq(len(app.be.patches), n, 'sem mudança na nuvem: nada recarregado nem gravado')


@teste('Infra', 'ajuste feito fora do app (tools/dados.py) vira aviso + Log uma única vez',
       dados=lambda: fx.base_db(ajustesExternos=[{'ts': '2026-11-26T10:00:00+00:00', 'desc': 'recategoriza 16 lançamentos'}]))
def t_ajuste_externo(app):
    app.abrir()
    app.esperar_toast('Dados corrigidos fora do app: recategoriza 16 lançamentos')
    log = app.js("()=>getLog().filter(function(e){return e.action==='ajuste_externo'})")
    eq([e['data']['desc'] for e in log], ['recategoriza 16 lançamentos'], 'registrado no Log de atividade')
    _gravacao_externa(app, 'Mercado')
    app.js("()=>document.dispatchEvent(new Event('visibilitychange'))")
    app.esperar_toast('Dados atualizados')
    eq(len(app.js("()=>getLog().filter(function(e){return e.action==='ajuste_externo'})")), 1, 'mesmo ajuste não é registrado de novo')


@teste('Infra', 'falha ao carregar: avisa e nunca grava o db vazio por cima da nuvem')
def t_load_falha(app):
    app.be.falhar_get = True
    app.abrir()
    app.esperar_toast('Não consegui carregar', timeout=8000)
    app.js("()=>{db.lancs.push({id:999,desc:'x',val:1,data:'2026-11-01',cat:'Outros',tipo:'e',sub:'av'});salvar();}")
    app.page.wait_for_timeout(1200)
    eq(app.be.patches, [], 'nenhum PATCH')


@teste('Infra', 'core/ carregado com ?v=APP_VERSION em todos os arquivos; listas do index e do sw.js batem')
def t_core_carga(app):
    reqs = []
    app.page.on('request', lambda r: reqs.append(r.url))
    app.abrir()
    import os, re
    from harness import ROOT
    v = app.js('()=>APP_VERSION')
    nomes = [n for n in reqs if '/core/' in n]
    arqs = sorted(f[:-3] for f in os.listdir(os.path.join(ROOT, 'core')) if f.endswith('.js'))
    eq(sorted(app.js('()=>CORE_ARQS')), arqs, 'CORE_ARQS do index.html lista todos os arquivos de core/')
    sw = open(os.path.join(ROOT, 'sw.js'), encoding='utf8').read()
    eq(sorted(re.findall(r"'(\w+)'", re.search(r'var CORE = \[([^\]]*)\]', sw).group(1))), arqs, 'CORE do sw.js lista todos os arquivos de core/')
    for a in arqs:
        check(any(n.endswith('/core/%s.js?v=%s' % (a, v)) for n in nomes), 'core/%s.js deveria carregar com ?v=%s — carregados: %s' % (a, v, nomes))
    check(not any(n.endswith('.js') for n in nomes), 'nenhum arquivo do core carregado sem versão: %s' % nomes)


@teste('Infra', 'falha de rede ao carregar o core/: recarrega sozinho uma vez e abre')
def t_core_retry(app):
    falhas = []
    def rota(route):
        if not falhas:
            falhas.append(route.request.url)
            return route.abort()
        return route.continue_()
    app.page.route(re.compile(r'.*/core/ciclo\.js.*'), rota)
    app.abrir()
    eq(len(falhas), 1, 'primeira tentativa falhou')
    check(app.visivel('#app-screen'), 'app abriu depois de recarregar')
    eq(app.js("()=>sessionStorage.getItem('ff_core_retry')"), None, 'marca de nova tentativa limpa após sucesso')


@teste('Infra', 'schemaVersion: dados antigos recebem a versão atual ao abrir')
def t_schema_carimbo(app):
    app.abrir()
    eq(app.salvo().get('schemaVersion'), app.js('()=>SCHEMA_VERSION'), 'primeiro save grava o schemaVersion')


@teste('Infra', 'schemaVersion mais novo que o app: só leitura, nunca grava por cima',
       dados=lambda: fx.base_db(schemaVersion=999))
def t_schema_mais_novo(app):
    app.abrir()
    app.esperar_toast('versão mais nova do app', timeout=8000)
    check(app.visivel('#app-screen'), 'app abre normalmente para leitura')
    app.js("()=>{db.lancs[0].desc='Antigo';salvar();}")
    app.page.wait_for_timeout(1200)
    eq(app.be.patches, [], 'nenhum PATCH')


@teste('Infra', 'navegação entre todas as abas e regra de visibilidade do +')
def t_nav(app):
    app.abrir()
    for pg, fab in [('dash', False), ('lanc', True), ('fix', True), ('parc', False), ('cc', True),
                    ('evo', False), ('cfg', False)]:
        app.nav(pg)
        eq(app.visivel('#fab'), fab, 'botão + na aba %s' % pg)


@teste('Infra', 'trocar mês pelas setas e por swipe')
def t_meses(app):
    app.abrir()
    app.ir_mes(1)
    eq(app.mes_label(), 'Dezembro 2026', 'seta ›')
    app.ir_mes(-2)
    eq(app.mes_label(), 'Outubro 2026', 'seta ‹')
    app.js("""()=>{function t(type,x){var tc=new Touch({identifier:1,target:document.body,clientX:x,clientY:300});
      document.dispatchEvent(new TouchEvent(type,{touches:type==='touchend'?[]:[tc],changedTouches:[tc],bubbles:true}));}
      t('touchstart',300);t('touchend',80);}""")
    eq(app.mes_label(), 'Novembro 2026', 'swipe para a esquerda avança o mês')


@teste('Infra', 'sair (logout) volta para a tela de login')
def t_logout(app):
    app.abrir()
    app.page.click('#user-btn')
    app.page.click('#user-menu button:has-text("Sair")')
    app.page.wait_for_selector('#login-screen', state='visible')


@teste('Infra', 'modal de confirmação fica por cima do modal aberto (z-index)')
def t_zindex(app):
    app.abrir()
    app.nav('lanc')
    linha(app, '#l-list', 'Mercado').locator('.ebtn').click()
    app.esperar_modal('ov-lanc')
    app.page.click('#btn-del-lanc')
    app.esperar_modal('ov-confirm')
    check(app.modal('ov-lanc'), 'modal de edição não deve fechar para abrir a confirmação')
    topo = app.js("()=>{var b=document.querySelector('#ov-confirm .dbtn').getBoundingClientRect();"
                  "return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2).closest('.ov').id}")
    eq(topo, 'ov-confirm', 'elemento no topo')
    app.page.click('#ov-confirm .cbtn')
    eq(len([l for l in app.db()['lancs'] if l['desc'] == 'Mercado']), 1, 'cancelar não remove')


@teste('Infra', 'descrição com HTML é exibida como texto (escHtml)')
def t_xss(app):
    app.abrir()
    novo_lanc(app, '<img src=x onerror="window.__xss=1">', 10, '2026-11-10')
    app.esperar_toast('Salvo')
    check(app.js('()=>!window.__xss'), 'HTML injetado foi executado')
    check(app.page.locator('#l-list img').count() == 0, 'tag <img> foi criada a partir da descrição')
    check('<img src=x' in app.texto('#l-list'), 'descrição deveria aparecer como texto')


# ═════════════════════════════════════════════════════════
# DASHBOARD
# ═════════════════════════════════════════════════════════
@teste('Dashboard', 'saldo, receitas e despesas do mês (fixos + lançamentos)')
def t_dash(app):
    app.abrir()
    check(brl(8100) in app.texto('#d-sal'), 'saldo de Novembro deveria ser 8.100')
    check(brl(11000) in app.texto('#d-rec'), 'receitas 11.000 (Salário fixo + Freela)')
    check(brl(2900) in app.texto('#d-exp'), 'despesas 2.900 (Aluguel + Internet + Mercado)')
    check('positivo' in app.texto('#d-msg'), 'mensagem de saldo positivo')


@teste('Dashboard', 'card do cartão soma só "Eu" e destaca família à parte')
def t_dash_cc(app):
    app.abrir()
    t = app.texto('#d-cc-card')
    check('Nubank' in t and brl(200) in t, 'fatura atual do Nubank = 200 (só Eu): %s' % t)
    check('família: ' + brl(150) in t, 'família 150 exibida separada')


@teste('Dashboard', 'gráficos renderizam e top 10 não inclui gasto da família')
def t_dash_charts(app):
    app.abrir()
    for el in ['#proj-re', '#proj-donut', '#proj-comp', '#proj-top5', '#proj-cccat']:
        check(app.js("s=>document.querySelector(s).innerHTML.trim().length>0", el), 'gráfico vazio: %s' % el)
    check('Presente mae' not in app.texto('#proj-top5'), 'gasto família apareceu no top 10')


@teste('Dashboard', 'desktop: menu lateral e gráficos em duas colunas', viewport={'width': 1280, 'height': 900})
def t_desktop(app):
    app.abrir()
    w = app.js("()=>document.querySelector('.nav').getBoundingClientRect().width")
    eq(round(w), 200, 'largura do menu lateral')
    n1 = app.js("()=>document.querySelectorAll('#dash-col1 > .card').length")
    n2 = app.js("()=>document.querySelectorAll('#dash-col2 > .card').length")
    check(n2 >= 2 and n1 >= 3, 'gráficos distribuídos nas duas colunas (col1=%d, col2=%d)' % (n1, n2))


# ═════════════════════════════════════════════════════════
# LANÇAMENTOS
# ═════════════════════════════════════════════════════════
@teste('Lançamentos', 'criar despesa avulsa pelo + e salvar na nuvem')
def t_lanc_add(app):
    app.abrir()
    nid0 = app.db()['nid']
    novo_lanc(app, 'Padaria', 12.5, '2026-11-10', cat='Alimentação')
    app.esperar_toast('Salvo')
    check(linha(app, '#l-list', 'Padaria').count() == 1, 'lançamento não aparece na lista')
    d = app.salvo()
    l = [x for x in d['lancs'] if x['desc'] == 'Padaria']
    check(l, 'lançamento não foi salvo')
    l = l[0]
    eq((l['val'], l['tipo'], l['sub'], l['cat'], l['data']), (12.5, 'e', 'av', 'Alimentação', '2026-11-10'), 'campos salvos')
    check(l['id'] >= nid0 and d['nid'] > nid0, 'contador nid deve avançar')
    app.nav('dash')
    check(brl(2912.5) in app.texto('#d-exp'), 'despesas do dashboard atualizadas')


@teste('Lançamentos', 'validação: descrição e valor obrigatórios')
def t_lanc_valid(app):
    app.abrir()
    novo_lanc(app, '', 10)
    app.esperar_toast('Informe a descrição')
    app.page.fill('#f-desc', 'X')
    app.page.fill('#f-val', '0')
    app.page.click('#ov-lanc .sbtn')
    app.esperar_toast('Valor inválido')
    check(app.modal('ov-lanc'), 'modal deve continuar aberto')


@teste('Lançamentos', 'criar receita atualiza saldo')
def t_lanc_receita(app):
    app.abrir()
    novo_lanc(app, 'Bônus', 500, '2026-11-21', tipo='r', cat='Outros')
    app.esperar_toast('Salvo')
    app.nav('dash')
    check(brl(8600) in app.texto('#d-sal'), 'saldo deveria subir para 8.600')


@teste('Lançamentos', 'parcelado em 3x cria 3 parcelas mensais e aparece em Parcelas')
def t_lanc_parc(app):
    app.abrir()
    novo_lanc(app, 'Curso', 300, '2026-11-26', cat='Educação', parcelas=3)
    app.esperar_toast('Salvo')
    d = app.salvo()
    ps = sorted([l for l in d['lancs'] if l['desc'].startswith('Curso')], key=lambda l: l['pn'])
    eq([(p['desc'], p['val'], p['data']) for p in ps],
       [('Curso (1/3)', 100, '2026-11-26'), ('Curso (2/3)', 100, '2026-12-26'), ('Curso (3/3)', 100, '2027-01-26')], 'parcelas')
    check(len({p['pid'] for p in ps}) == 1 and all(p['sub'] == 'pa' and p['pt'] == 3 and p['total'] == 300 for p in ps), 'grupo de parcelas')
    app.nav('parc')
    t = app.texto('#p-list')
    check('Curso' in t and '1/3' in t, 'progresso 1/3 na aba Parcelas: %s' % t)


@teste('Lançamentos', 'editar valor e excluir com confirmação')
def t_lanc_edit_del(app):
    app.abrir()
    app.nav('lanc')
    linha(app, '#l-list', 'Mercado').locator('.ebtn').click()
    app.esperar_modal('ov-lanc')
    eq(app.texto('#m-title'), 'Editar Lançamento', 'título do modal')
    app.page.fill('#f-val', '350')
    app.page.click('#ov-lanc .sbtn')
    app.esperar_toast('Atualizado')
    eq([l['val'] for l in app.salvo()['lancs'] if l['desc'] == 'Mercado'], [350], 'valor editado salvo')
    linha(app, '#l-list', 'Mercado').locator('.ebtn').click()
    app.page.click('#btn-del-lanc')
    app.confirmar()
    app.esperar_toast('Removido')
    d = app.salvo()
    check(not [l for l in d['lancs'] if l['desc'] == 'Mercado'], 'não foi removido')
    check(d['nid'] >= 100, 'contador não pode voltar')


@teste('Lançamentos', 'fatura automática do cartão: valor só "Eu" e drill-down das compras')
def t_lanc_fatura(app):
    app.abrir()
    app.nav('lanc')
    app.ir_mes(1)  # fatura de Novembro vence em 17/12
    f = linha(app, '#l-list', 'Fatura Nubank Nov/2026')
    eq(f.count(), 1, 'linha da fatura de Novembro em Dezembro')
    check(brl(200) in f.inner_text().replace('\xa0', ' '), 'fatura = 200 (sem os 150 da família)')
    f.click()
    t = app.texto('#l-list')
    check('Restaurante' in t and 'Presente mae' not in t, 'drill-down deve listar só compras Eu')


@teste('Lançamentos', 'filtro por conta (chips)', dados=lambda: fx.base_db(
    contas=[{'id': 50, 'nome': 'Itaú', 'plAccId': 'x', 'itemId': 'i'}],
    lancs=fx._BASE['lancs'] + [{'id': 13, 'desc': 'Pix Joao', 'val': 45, 'data': '2026-11-18', 'cat': 'Outros', 'tipo': 'e', 'sub': 'imp', 'contaId': 50}]))
def t_lanc_chips(app):
    app.abrir()
    app.nav('lanc')
    app.page.click('#l-list button:has-text("Itaú")')
    t = app.texto('#l-list')
    check('Pix Joao' in t and 'Mercado' not in t and 'Fixos do mês' not in t, 'filtro Itaú: %s' % t)
    app.page.click('#l-list button:has-text("Sem conta")')
    t = app.texto('#l-list')
    check('Mercado' in t and 'Pix Joao' not in t, 'filtro Sem conta')
    app.page.click('#l-list button:has-text("Todas")')
    check('Pix Joao' in app.texto('#l-list') and 'Mercado' in app.texto('#l-list'), 'Todas')


# ═════════════════════════════════════════════════════════
# FIXOS
# ═════════════════════════════════════════════════════════
@teste('Fixos', 'criar fixo vale do mês atual em diante')
def t_fixo_add(app):
    app.abrir()
    app.nav('fix')
    app.page.click('#fab')
    app.esperar_modal('ov-fix')
    app.page.fill('#fx-desc', 'Academia')
    app.page.fill('#fx-val', '120')
    app.page.fill('#fx-dia', '8')
    app.page.select_option('#fx-cat', 'Saúde')
    app.page.click('#ov-fix .sbtn')
    app.esperar_toast('Salvo')
    check('Academia' in app.texto('#fix-list'), 'fixo na lista')
    d = app.salvo()
    f = [x for x in d['fixos'] if x['desc'] == 'Academia'][0]
    eq((f['ini'], f['fim'], f['tipo'], f['val']), ('2026-11', None, 'e', 120), 'versão do fixo')
    app.nav('lanc')
    check('Academia' in app.texto('#l-list'), 'aparece em Fixos do mês (Nov)')
    app.ir_mes(1)
    check('Academia' in app.texto('#l-list'), 'aparece em Dezembro')
    app.ir_mes(-2)
    check('Academia' not in app.texto('#l-list'), 'não aparece em Outubro (antes do início)')


@teste('Fixos', 'editar cria nova versão a partir do mês; meses anteriores mantêm valor')
def t_fixo_edit(app):
    app.abrir()
    app.nav('fix')
    linha(app, '#fix-list', 'Aluguel').locator('.ebtn').click()
    app.esperar_modal('ov-fix')
    check('Novembro 2026' in app.texto('#fx-mes-info'), 'aviso do mês de início da nova versão')
    app.page.fill('#fx-val', '2700')
    app.page.click('#ov-fix .sbtn')
    app.esperar_toast('Salvo')
    d = app.salvo()
    vs = sorted([f for f in d['fixos'] if f['gid'] == 2], key=lambda f: f['ini'])
    eq([(v['ini'], v['fim'], v['val']) for v in vs], [('2026-01', '2026-11', 2500), ('2026-11', None, 2700)], 'versões')
    app.nav('lanc')
    check(brl(2700) in linha(app, '#l-list', 'Aluguel').inner_text().replace('\xa0', ' '), 'Novembro com 2.700')
    app.ir_mes(-1)
    check(brl(2500) in linha(app, '#l-list', 'Aluguel').inner_text().replace('\xa0', ' '), 'Outubro mantém 2.500')


@teste('Fixos', 'encerrar recorrência preserva histórico')
def t_fixo_end(app):
    app.abrir()
    app.nav('fix')
    linha(app, '#fix-list', 'Internet').locator('.ebtn').click()
    app.page.click('#btn-del-fix')
    app.confirmar()
    app.esperar_toast('encerrada')
    check('encerrados' in app.texto('#fix-list').lower(), 'card de encerrados')
    app.nav('lanc')
    check('Internet' not in app.texto('#l-list'), 'some de Novembro')
    app.ir_mes(-1)
    check('Internet' in app.texto('#l-list'), 'histórico de Outubro mantido')


@teste('Fixos', 'editar só este mês (ocorrência) não afeta os outros meses')
def t_ocorr_edit(app):
    app.abrir()
    app.nav('lanc')
    linha(app, '#l-list', 'Internet').locator('.ebtn').click()
    app.esperar_modal('ov-ocorr')
    eq(app.texto('#ocorr-mes-label'), 'Novembro 2026', 'mês da ocorrência')
    app.page.fill('#oc-val', '130')
    app.page.click('#ov-ocorr .sbtn')
    app.esperar_toast('Mês atualizado')
    r = linha(app, '#l-list', 'Internet').inner_text().replace('\xa0', ' ')
    check(brl(130) in r and 'Editado' in r, 'Novembro editado: %s' % r)
    o = [x for x in app.salvo()['ocorrs'] if x['gid'] == 3]
    eq((o[0]['mk'], o[0]['val'], o[0]['deleted']), ('2026-11', 130, False), 'ocorrência salva')
    app.ir_mes(1)
    check(brl(100) in linha(app, '#l-list', 'Internet').inner_text().replace('\xa0', ' '), 'Dezembro continua 100')


@teste('Fixos', 'excluir só este mês')
def t_ocorr_del(app):
    app.abrir()
    app.nav('lanc')
    linha(app, '#l-list', 'Internet').locator('.ebtn').click()
    app.page.click('#ov-ocorr .dbtn')
    app.confirmar()
    check('Internet' not in app.texto('#l-list'), 'removido de Novembro')
    app.ir_mes(1)
    check('Internet' in app.texto('#l-list'), 'Dezembro mantém')
    o = [x for x in app.salvo()['ocorrs'] if x['gid'] == 3][0]
    eq((o['mk'], o['deleted']), ('2026-11', True), 'ocorrência deleted')


# ═════════════════════════════════════════════════════════
# PARCELAS
# ═════════════════════════════════════════════════════════
def _sofa():
    ls = [{'id': 200 + i, 'desc': 'Sofá (%d/3)' % (i + 1), 'val': 500, 'data': d, 'cat': 'Moradia', 'tipo': 'e',
           'sub': 'pa', 'pid': 200, 'pn': i + 1, 'pt': 3, 'total': 1500}
          for i, d in enumerate(['2026-10-10', '2026-11-10', '2026-12-10'])]
    return fx.base_db(lancs=fx._BASE['lancs'] + ls, nid=300)


@teste('Parcelas', 'progresso conta parcelas vencidas/pagas e excluir remove o grupo', dados=_sofa)
def t_parc(app):
    app.abrir()
    app.nav('parc')
    t = app.texto('#p-list')
    check('Sofá' in t and '2/3' in t and '67%' in t, 'progresso 2/3: %s' % t)
    app.page.click('#p-list button')
    app.confirmar()
    app.esperar_toast('Parcelamento removido')
    check('Nenhum parcelamento' in app.texto('#p-list'), 'lista vazia')
    check(not [l for l in app.salvo()['lancs'] if l.get('pid') == 200], 'parcelas removidas da nuvem')


# ═════════════════════════════════════════════════════════
# CARTÕES
# ═════════════════════════════════════════════════════════
@teste('Cartões', 'fatura do mês: janela de fechamento, Eu vs Família')
def t_cc_fatura(app):
    app.abrir()
    app.nav('cc')
    check(brl(200) in app.texto('#cc-list'), 'card na lista com fatura atual (só Eu)')
    abrir_cartao(app)
    t = app.texto('#cc-fatura-content')
    check('11/10 a 10/11' in t, 'período da fatura de Novembro (fecha dia 10): %s' % t[:80])
    check('Restaurante' in t and 'Presente mae' in t and 'Uber' not in t, 'Uber (15/11) é da próxima fatura')
    check('Seus gastos' in t and brl(200) in t and 'A reembolsar' in t and brl(150) in t, 'totais Eu / família')
    app.ir_mes(1)
    check('Uber' in app.texto('#cc-fatura-content'), 'Uber na fatura de Dezembro')


@teste('Cartões', 'novo gasto Eu e Família atualizam fatura, dashboard e lançamento da fatura')
def t_cc_gastos(app):
    app.abrir()
    abrir_cartao(app)
    for desc, val, data, fam in [('Livro', 80, '2026-11-08', False), ('Tenis filho', 100, '2026-11-09', True)]:
        app.page.click('#fab')
        app.esperar_modal('ov-cc-lanc')
        if fam:
            app.page.click('#tit-fam')
        app.page.fill('#cl-desc', desc)
        app.page.fill('#cl-val', str(val))
        app.page.fill('#cl-data', data)
        app.page.select_option('#cl-cat', 'Educação')
        app.page.click('#ov-cc-lanc .sbtn')
        app.esperar_toast('Salvo')
    t = app.texto('#cc-fatura-content')
    check(brl(280) in t and brl(250) in t, 'Seus gastos 280 / A reembolsar 250: %s' % t[:200])
    d = app.salvo()
    fat = [l for l in d['lancs'] if l['sub'] == 'fat' and l['ccMk'] == '2026-11']
    eq([f['val'] for f in fat], [280], 'lançamento da fatura (syncFaturas) só com Eu')
    eq([l['titular'] for l in d['ccLancs'] if l['desc'] == 'Tenis filho'], ['fam'], 'titular família salvo')
    app.nav('dash')
    check(brl(280) in app.texto('#d-cc-card') and 'família: ' + brl(250) in app.texto('#d-cc-card'), 'dashboard')


@teste('Cartões', 'compra parcelada no cartão gera parcelas em faturas seguidas')
def t_cc_parc(app):
    app.abrir()
    abrir_cartao(app)
    app.page.click('#fab')
    app.page.fill('#cl-desc', 'Geladeira')
    app.page.fill('#cl-val', '900')
    app.page.fill('#cl-data', '2026-11-02')
    app.page.select_option('#cl-parc', '3')
    app.page.click('#ov-cc-lanc .sbtn')
    app.esperar_toast('Salvo')
    d = app.salvo()
    ps = sorted([l for l in d['ccLancs'] if l['desc'].startswith('Geladeira')], key=lambda l: l['pn'])
    eq([(p['val'], p['data'], p['pn'], p['pt']) for p in ps],
       [(300, '2026-11-02', 1, 3), (300, '2026-12-02', 2, 3), (300, '2027-01-02', 3, 3)], 'parcelas no cartão')
    check('Geladeira (1/3)' in app.texto('#cc-fatura-content'), 'parcela 1 na fatura de Novembro')
    app.ir_mes(1)
    check('Geladeira (2/3)' in app.texto('#cc-fatura-content'), 'parcela 2 na fatura de Dezembro')
    # excluir todas as parcelas pela parcela 2
    linha(app, '#cc-fatura-content', 'Geladeira (2/3)').locator('.ebtn').click()
    app.page.click('#btn-del-cc-lanc')
    app.confirmar('Remover todas as parcelas')
    app.esperar_toast('Todas as parcelas removidas')
    check(not [l for l in app.salvo()['ccLancs'] if l['desc'].startswith('Geladeira')], 'série removida')


@teste('Cartões', 'cadastrar 2º cartão, limite de 2, editar e excluir cartão')
def t_cc_cad(app):
    app.abrir()
    app.nav('cc')
    app.page.click('#fab')
    app.esperar_modal('ov-cc-cad')
    app.page.fill('#cc-nome', 'Inter')
    app.page.fill('#cc-limite', '3000')
    app.page.fill('#cc-fecha', '5')
    app.page.fill('#cc-vence', '12')
    app.page.click('#ov-cc-cad .sbtn')
    app.esperar_toast('Cartão salvo')
    eq(app.page.locator('.cc-card').count(), 2, 'dois cartões')
    app.page.click('#fab')
    app.esperar_toast('Máximo 2 cartões')
    # editar o Nubank
    app.page.locator('.cc-card', has_text='Nubank').locator('button').click()
    app.page.fill('#cc-limite', '6000')
    app.page.click('#ov-cc-cad .sbtn')
    app.esperar_toast('Cartão salvo')
    eq([c['limite'] for c in app.salvo()['cartoes'] if c['nome'] == 'Nubank'], [6000], 'limite editado')
    # excluir o Nubank: some com gastos e faturas
    app.page.locator('.cc-card', has_text='Nubank').locator('button').click()
    app.page.click('#btn-del-cc')
    app.confirmar()
    app.esperar_toast('Cartão excluído')
    d = app.salvo()
    check(not [c for c in d['cartoes'] if c['id'] == 20], 'cartão removido')
    check(not [l for l in d['ccLancs'] if l['ccId'] == 20], 'gastos do cartão removidos')
    check(not [l for l in d['lancs'] if l['sub'] == 'fat' and l.get('ccId') == 20], 'faturas do cartão removidas')


@teste('Cartões', 'resumo família lista só os gastos da família')
def t_cc_resumo(app):
    app.abrir()
    abrir_cartao(app)
    app.page.click('#cc-fatura-content button:has-text("Resumo")')
    app.esperar_modal('ov-resumo-familia')
    t = app.texto('#resumo-familia-content')
    check('Gastos Família — Novembro 2026' in t and 'Presente mae' in t and 'Restaurante' not in t and 'Total' in t, t)


@teste('Cartões', 'validação do gasto no cartão')
def t_cc_valid(app):
    app.abrir()
    abrir_cartao(app)
    app.page.click('#fab')
    app.page.click('#ov-cc-lanc .sbtn')
    app.esperar_toast('Informe a descrição')


# ═════════════════════════════════════════════════════════
# IMPORTAÇÃO — EXTRATO (conta corrente)
# ═════════════════════════════════════════════════════════
EXTRATO_ITAU = ('data;lançamento;ag./origem;valor\n'
                '05/11/2026;SALARIO EMPRESA ALFA;;10.000\n'
                '10/11/2026;PIX ALUGUEL IMOBILIARIA;;-2.500\n'
                '12/11/2026;MERCADO BOM;;-300\n'
                '21/11/2026;SALDO DO DIA;;7.200\n')


@teste('Importar extrato', 'Itaú CSV: preview, possível duplicata desmarcada, supressão de fixo vinculada')
def t_ext_itau(app):
    app.abrir()
    importar_extrato(app, 'extrato.csv', EXTRATO_ITAU)
    s = app.texto('#ext-summary')
    check('3 novos' in s and 'possível duplicata' in s, 'resumo: %s' % s)
    t = app.texto('#ext-preview')
    check('SALDO' not in t, 'linha de saldo deve ser ignorada')
    eq(app.texto('#ext-confirm-btn'), 'Importar 2 lançamentos', 'MERCADO BOM (mesmo dia/valor do Mercado) vem desmarcado')
    fixos = app.texto('#ext-fixos')
    check('Aluguel' in fixos and 'Novembro/2026' in fixos, 'fixos do período listados: %s' % fixos)
    app.page.locator('#ext-fixos div[style*="3a2f0a"]', has_text='Aluguel').locator('input').check()
    app.page.click('#ext-confirm-btn')
    app.esperar_toast('2 lançamentos importados')
    d = app.salvo()
    imp = {l['desc']: l for l in d['lancs'] if l['sub'] == 'imp'}
    eq(sorted(imp), ['PIX ALUGUEL IMOBILIARIA', 'SALARIO EMPRESA ALFA'], 'importados')
    eq((imp['SALARIO EMPRESA ALFA']['tipo'], imp['SALARIO EMPRESA ALFA']['val']), ('r', 10000), 'crédito vira receita')
    eq(imp['PIX ALUGUEL IMOBILIARIA'].get('subGid'), 2, 'débito vinculado ao fixo suprimido')
    o = [x for x in d['ocorrs'] if x['gid'] == 2][0]
    eq((o['mk'], o['deleted'], o.get('sub'), o.get('subVal')), ('2026-11', True, True, 2500), 'supressão do Aluguel')
    # reimportar o mesmo arquivo → dedup
    importar_extrato(app, 'extrato.csv', EXTRATO_ITAU)
    check('2 já importados' in app.texto('#ext-summary'), 'reimportação deduplicada: %s' % app.texto('#ext-summary'))


@teste('Importar extrato', 'Itaú CSV com centavos (vírgula decimal) mantém os centavos')
def t_ext_centavos(app):
    app.abrir()
    importar_extrato(app, 'extrato.csv', 'data;lançamento;ag./origem;valor\n18/11/2026;PADARIA CENTRAL;;-45,90\n')
    t = app.texto('#ext-preview')
    check(brl(45.90) in t, 'valor deveria ser R$ 45,90 — preview mostra: %s' % t)


@teste('Importar extrato', 'Itaú XLS/XLSX (SheetJS)')
def t_ext_xlsx(app):
    app.abrir()
    arq = xlsx([['Extrato Conta Corrente'], ['data', 'lançamento', 'ag./origem', 'valor (R$)'],
                ['18/11/2026', 'PADARIA CENTRAL', '', '-45,90'], ['19/11/2026', 'PIX RECEBIDO JOAO', '', '120,00']])
    importar_extrato(app, 'extrato.xlsx', arq, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    t = app.texto('#ext-preview')
    check('PADARIA CENTRAL' in t and brl(45.90) in t and '+' + brl(120) in t, 'preview XLSX: %s' % t)


@teste('Importar extrato', 'Santander XLSX (colunas crédito/débito)')
def t_ext_santander(app):
    app.abrir()
    head = [['Santander'], ['Agência'], ['Conta'], ['Período'], [''],
            ['Data', 'Descrição', 'Docto', 'Situação', 'Crédito (R$)', 'Débito (R$)', 'Saldo (R$)']]
    rows = [['03/11/2026', 'PIX RECEBIDO MARIA', '1', '', '1.500,00', '', '1'],
            ['04/11/2026', 'CONTA DE LUZ ENEL', '2', '', '', '-210,35', '1']]
    importar_extrato(app, 'santander.xlsx', xlsx(head + rows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    t = app.texto('#ext-preview')
    check('PIX RECEBIDO MARIA' in t and '+' + brl(1500) in t, 'crédito Santander: %s' % t)
    check('CONTA DE LUZ ENEL' in t and '-' + brl(210.35) in t, 'débito Santander: %s' % t)


@teste('Importar extrato', 'pagamento real absorve a parcela avulsa (sem duplicar)', dados=lambda: fx.base_db(
    lancs=fx._BASE['lancs'] + [{'id': 301, 'desc': 'Passeio Caminho da Fé (2/3)', 'val': 400, 'data': '2026-11-20', 'cat': 'Lazer',
                                'tipo': 'e', 'sub': 'pa', 'pid': 300, 'pn': 2, 'pt': 3, 'total': 1200}], nid=400))
def t_ext_parcela(app):
    app.abrir()
    importar_extrato(app, 'extrato.csv', 'data;lançamento;ag./origem;valor\n21/11/2026;PIX TRANSF FOCA;;-400\n')
    check('2/3' in app.texto('#ext-preview'), 'preview deve sugerir vínculo com a parcela 2/3')
    app.page.click('#ext-confirm-btn')
    app.esperar_toast('marcada como paga')
    d = app.salvo()
    p = [l for l in d['lancs'] if l['id'] == 301][0]
    check(p.get('pago') and p.get('pagoData') == '2026-11-21' and p.get('obs') == 'PIX TRANSF FOCA', 'parcela paga: %s' % p)
    check(not [l for l in d['lancs'] if l['sub'] == 'imp' and l['val'] == 400], 'débito não pode virar lançamento separado')


@teste('Importar extrato', 'ciclo dia 25: supressão vai para o mês do CICLO (Dezembro)', dados=lambda: fx.base_db(
    cfg={'modelo': 'custom', 'diaInicio': 25}))
def t_ext_ciclo(app):
    app.abrir()
    check('25 Nov' in app.mes_label(), 'hoje (26/11) já está no ciclo de Dezembro: %s' % app.mes_label())
    importar_extrato(app, 'extrato.csv', 'data;lançamento;ag./origem;valor\n25/11/2026;INTERNET CLARO;;-100\n')
    fixos = app.texto('#ext-fixos')
    check('Dezembro/2026' in fixos and 'Novembro/2026' not in fixos, 'fixos do ciclo de Dezembro: %s' % fixos)
    app.page.locator('#ext-fixos div[style*="3a2f0a"]', has_text='Internet').locator('input').check()
    app.page.click('#ext-confirm-btn')
    app.esperar_toast('importado')
    o = [x for x in app.salvo()['ocorrs'] if x['gid'] == 3][0]
    eq(o['mk'], '2026-12', 'ocorr da supressão chaveada pelo ciclo (invariante 16)')
    app.nav('lanc')
    check('Internet' not in app.page.locator('#l-list .card', has_text='Fixos do mês').inner_text(), 'Internet suprimida no ciclo exibido')


# ═════════════════════════════════════════════════════════
# IMPORTAÇÃO — FATURA (cartão)
# ═════════════════════════════════════════════════════════
FATURA_CSV = ('date,title,amount\n'
              '2026-11-03,PADARIA CENTRAL,25.5\n'
              '2026-11-04,LOJA TV I1/3,300\n'
              '2026-11-08,Pagamento recebido,-500\n')


@teste('Importar fatura', 'CSV: categoria automática, titular, parcelas futuras e dedup')
def t_fat_csv(app):
    app.abrir()
    importar_cartao(app, 'fatura.csv', FATURA_CSV)
    app.esperar_modal('ov-import-csv')
    s = app.texto('#import-summary')
    check('2 novos' in s and '1 pagamento' in s, 'resumo: %s' % s)
    check('+2↗' in app.texto('#import-preview'), 'parcela 1/3 deve prever 2 futuras')
    app.page.locator('#import-preview > div', has_text='LOJA TV').locator('button').click()  # EU → FAM
    app.page.click('#import-confirm-btn')
    app.esperar_toast('+2 parcelas futuras')
    d = app.salvo()
    pad = [l for l in d['ccLancs'] if l['desc'] == 'PADARIA CENTRAL'][0]
    eq((pad['cat'], pad['titular'], pad['ccId']), ('Alimentação', 'eu', 20), 'PADARIA')
    tv = sorted([l for l in d['ccLancs'] if l['desc'] == 'LOJA TV'], key=lambda l: l['pn'])
    eq([(l['pn'], l['data'], l['titular']) for l in tv], [(1, '2026-11-04', 'fam'), (2, '2026-12-04', 'fam'), (3, '2027-01-04', 'fam')], 'parcelas')
    importar_cartao(app, 'fatura.csv', FATURA_CSV)
    app.esperar_modal('ov-import-csv')
    check('0 novos' in app.texto('#import-summary') and '2 já existentes' in app.texto('#import-summary'), 'dedup na reimportação')


@teste('Importar fatura', 'XLSX: valores em formato US, parcela "Parcela X de Y", titular/adicional')
def t_fat_xlsx(app):
    app.abrir()
    arq = xlsx([['Fatura'], ['', 'Data', 'Descrição', 'Parcela', 'Valor', '', 'Portador'],
                ['', '03/11/2026', 'POSTO SHELL', '', 'R$ 1,234.56', '', 'Titular'],
                ['', '04/11/2026', 'MAGAZINE', 'Parcela 2 de 4', 'R$ 99.90', '', 'Adicional']])
    importar_cartao(app, 'fatura.xlsx', arq, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    app.esperar_modal('ov-import-csv', timeout=20000)
    app.page.click('#import-confirm-btn')
    app.esperar_toast('importado')
    d = app.salvo()
    p = [l for l in d['ccLancs'] if l['desc'] == 'POSTO SHELL'][0]
    eq((p['val'], p['cat'], p['titular']), (1234.56, 'Transporte', 'eu'), 'POSTO SHELL')
    m = sorted([l for l in d['ccLancs'] if l['desc'] == 'MAGAZINE'], key=lambda l: l['pn'])
    eq([(l['pn'], l['titular']) for l in m], [(2, 'fam'), (3, 'fam'), (4, 'fam')], 'MAGAZINE 2/4 + futuras, adicional = família')


def _fatura_santander_html(venc, linhas):
    return ('<p>Santander</p><p>Vencimento %s</p><p>Detalhamento da Fatura</p>' % venc
            + ''.join('<p>%s</p>' % l for l in linhas) + '<p>Juros e Custo Efetivo Total</p>')


@teste('Importar fatura', 'PDF Santander: compras e parcela com futuras')
def t_fat_pdf_sant(app):
    app.abrir()
    pdf = pdf_de_html(app, _fatura_santander_html('17/12/2026', [
        '03/11 PADARIA CENTRAL 25,50', '04/11 LOJA TV 01/03 300,00', '08/11 PAGAMENTO DE FATURA 500,00']))
    importar_cartao(app, 'fatura.pdf', pdf, 'application/pdf')
    abrir_pdf_fatura(app, 'fatura.pdf', pdf)
    app.esperar_modal('ov-import-extrato', timeout=30000)
    eq(app.texto('#ov-import-extrato h3'), 'Importar fatura PDF', 'título do preview')
    t = app.texto('#ext-preview')
    check('PADARIA CENTRAL' in t and 'LOJA TV' in t and 'PAGAMENTO' not in t, 'itens do PDF: %s' % t)
    app.page.click('#ext-confirm-btn')
    app.esperar_toast('parcelas futuras')
    d = app.salvo()
    tv = sorted([l for l in d['ccLancs'] if l['desc'] == 'LOJA TV'], key=lambda l: l['pn'])
    eq([(l['pn'], l['data']) for l in tv], [(1, '2026-11-10'), (2, '2026-12-10'), (3, '2027-01-10')], 'parcelas no mês da fatura (vence 17/12 = fatura de Novembro)')
    eq([l['data'] for l in d['ccLancs'] if l['desc'] == 'PADARIA CENTRAL'], ['2026-11-03'], 'data da compra')


@teste('Importar fatura', 'PDF Itaú em 2 colunas: nenhuma transação da coluna direita se perde')
def t_fat_pdf_itau(app):
    app.abrir()
    esq = [('02/11', 'PADARIA A', '10,00'), ('03/11', 'FARMACIA B', '20,00'), ('04/11', 'POSTO C', '30,00'), ('05/11', 'LIVRARIA D', '40,00')]
    dir_ = [('06/11', 'MERCADO E', '50,00'), ('07/11', 'CINEMA F', '60,00'), ('08/11', 'TOKIO MARINE', '70,00'), ('09/11', 'GABRIELLE', '80,00')]
    def col(itens, x):
        return ''.join('<div style="position:absolute;left:%dpx;top:%dpx"><span>%s</span><span style="position:absolute;left:45px;white-space:nowrap">%s</span>'
                       '<span style="position:absolute;left:190px">%s</span></div>' % (x, 140 + 22 * i, d, n, v) for i, (d, n, v) in enumerate(itens))
    html = ('<div style="position:relative;height:400px"><div>Itaú Unibanco</div><div style="position:absolute;top:30px">Vencimento: 17/12/2026</div>'
            '<div style="position:absolute;top:90px">Lançamentos: compras e saques</div>' + col(esq, 0) + col(dir_, 360) + '</div>')
    pdf = pdf_de_html(app, html)
    importar_cartao(app, 'fatura.pdf', pdf, 'application/pdf')
    abrir_pdf_fatura(app, 'fatura.pdf', pdf)
    app.esperar_modal('ov-import-extrato', timeout=30000)
    t = app.texto('#ext-preview')
    faltam = [n for _, n, _ in esq + dir_ if n not in t]
    check(not faltam, 'transações perdidas no parse 2 colunas: %s' % faltam)
    check('8 novos' in app.texto('#ext-summary'), 'resumo: %s' % app.texto('#ext-summary'))


@teste('Importar fatura', 'conferência PDF × site: adicionar faltante e mover para próxima fatura', dados=lambda: fx.base_db(
    ccLancs=fx._BASE['ccLancs'] + [{'id': 24, 'ccId': 20, 'desc': 'Cinema', 'val': 40, 'data': '2026-11-07', 'cat': 'Lazer', 'titular': 'eu', 'sub': 'av'}]))
def t_conferencia(app):
    app.abrir()
    abrir_cartao(app)
    pdf = pdf_de_html(app, _fatura_santander_html('17/11/2026', [
        '05/11 RESTAURANTE 200,00', '06/11 PRESENTE MAE 150,00', '09/11 FARMACIA X 30,00']))
    escolher_arquivo(app, lambda: app.page.click('button:has-text("Conferir")'), 'fatura.pdf', pdf, 'application/pdf')
    abrir_pdf_fatura(app, 'fatura.pdf', pdf)
    app.esperar_modal('ov-conf-fatura', timeout=30000)
    t = app.texto('#conf-fatura-content')
    check('faltando no site (1)' in t and 'FARMACIA X' in t, 'faltando: %s' % t)
    check('não está na fatura (1)' in t and 'Cinema' in t, 'sobrando: %s' % t)
    app.page.click('#conf-fatura-content button:has-text("Adicionar")')
    app.page.click('#conf-fatura-content button:has-text("Próxima fatura")')
    app.esperar_toast('Movido para a fatura de Dezembro/2026')
    check('Tudo confere' in app.texto('#conf-fatura-content'), 'após ajustes a fatura deve bater')
    d = app.salvo()
    eq([l.get('fatMk') for l in d['ccLancs'] if l['desc'] == 'FARMACIA X'], ['2026-11'], 'faltante adicionado nesta fatura')
    eq([l.get('fatMk') for l in d['ccLancs'] if l['desc'] == 'Cinema'], ['2026-12'], 'sobrando movido p/ próxima')


# ═════════════════════════════════════════════════════════
# OPEN FINANCE (Pluggy)
# ═════════════════════════════════════════════════════════
@teste('Pluggy', 'conectar banco pelo widget e nomear a conexão', prompt='Itaú Teste')
def t_pl_conectar(app):
    app.abrir()
    app.nav('cfg')
    app.page.click('button:has-text("Conectar banco")')
    app.esperar_toast('conectado')
    d = app.salvo()
    eq(d.get('pluggyItems'), ['item-novo'], 'item salvo')
    eq(d.get('pluggyItemNames', {}).get('item-novo'), 'Itaú Teste', 'nome da conexão')
    eq(app.js('()=>window.__pluggyOpts.includeSandbox'), False, 'produção não pode usar sandbox')


@teste('Pluggy', 'configurar contas: conta incluída e cartão mapeado pelo nome', pluggy=fx.pluggy_itau,
       dados=lambda: fx.base_db(pluggyItems=['item-1'], pluggyItemNames={'item-1': 'Itaú'}))
def t_pl_config(app):
    app.abrir()
    app.nav('cfg')
    app.page.click('button:has-text("Configurar contas")')
    app.esperar_modal('ov-imp-cfg')
    app.page.wait_for_selector('#imp-cfg-content select')
    eq(app.page.locator('#imp-cfg-content select').input_value(), '20', 'cartão Pluggy "Nubank" → cartão Nubank do app')
    app.page.click('#ov-imp-cfg .sbtn')
    app.esperar_toast('Configuração salva')
    a = app.salvo()['pluggyAccs']
    check(a['acc-cc']['configurado'] and a['acc-cc']['incluir'] and a['acc-card']['ccId'] == 20, 'config salva: %s' % a)


@teste('Pluggy', 'sincronizar sem configurar abre a configuração', pluggy=fx.pluggy_itau,
       dados=lambda: fx.base_db(pluggyItems=['item-1'], pluggyItemNames={'item-1': 'Itaú'}))
def t_pl_sem_config(app):
    app.abrir()
    sincronizar(app)
    app.esperar_toast('Configure o que importar primeiro')
    app.esperar_modal('ov-imp-cfg')


@teste('Pluggy', 'sync: vínculo automático, duplicata, revisão, folha do lançamento e mesclar', pluggy=fx.pluggy_itau,
       dados=fx.com_pluggy_configurado)
def t_pl_sync(app):
    app.abrir()
    sincronizar(app)
    app.esperar_modal('ov-sync')
    top = app.texto('#sync-top')
    check('Fixos de Novembro/2026' in top and '2 vinculados' in top, 'Salário e Aluguel ligados por valor exato: %s' % top)
    check('Arevisar3' in top.replace(' ', '').replace('\n', ''), 'A revisar = duplicata + Pix sem categoria + TV: %s' % top)
    app.page.click('.sy-tab:has-text("Todos")')
    lst = app.texto('#sync-content')
    for s in ['Remuneracao EMPRESA ALFA', 'IMOBILIARIA LAR', 'CLARO NET', 'IFOOD', 'LOJA TV', 'parece duplicata', 'pagamento de fatura', 'estorno']:
        check(s in lst, 'falta na lista do sync: %s' % s)
    check('valor exato' in lst, 'chip de vínculo automático')
    # CLARO NET (104,90) → ligar ao fixo Internet pela folha
    app.page.click('.sy-row:has-text("CLARO NET") .sy-main')
    app.esperar_modal('ov-sync-item')
    app.page.click('#sync-item-content .sy-opt:has-text("Internet")')
    check('Lembrar nos próximos meses' in app.texto('#sync-item-content'), 'opção de lembrar')
    app.page.click('#sync-item-content .sbtn')
    app.esperar_modal('ov-sync-item', False)
    # IFOOD → Família
    app.page.click('.sy-row:has-text("IFOOD") .sy-main')
    app.page.click('#sync-item-content button:has-text("Família")')
    app.page.click('#sync-item-content .sbtn')
    check('3 vinculados' in app.texto('#sync-top'), 'barra de fixos atualizada')
    app.page.click('#sync-merge-btn')
    app.esperar_toast('fixo(s) baixado(s)')
    check(not app.modal('ov-sync'), 'preview fecha ao mesclar')
    d = app.salvo()
    imp = {l['desc']: l for l in d['lancs'] if l.get('plId')}
    eq(sorted(imp), sorted(['Remuneracao EMPRESA ALFA', 'Pix enviado IMOBILIARIA LAR', 'Pagamento de Pix QR Code CLARO NET', 'Pix enviado Joao Silva']), 'lançamentos de conta importados')
    conta = [c for c in d['contas'] if c['plAccId'] == 'acc-cc'][0]
    check(all(l['contaId'] == conta['id'] for l in imp.values()), 'contaId preenchido')
    eq(imp['Pagamento de Pix QR Code CLARO NET'].get('subGid'), 3, 'CLARO ligado ao fixo Internet')
    sup = {o['gid']: o for o in d['ocorrs'] if o.get('sub')}
    eq(sorted(sup), [1, 2, 3], 'Salário, Aluguel e Internet baixados')
    eq((sup[3]['mk'], sup[3]['subVal']), ('2026-11', 104.9), 'supressão com valor real')
    cc = [l for l in d['ccLancs'] if l.get('plId') or l['desc'] == 'LOJA TV']
    eq([l['titular'] for l in cc if l['desc'] == 'IFOOD RESTAURANTE'], ['fam'], 'IFOOD como família')
    eq(sorted(l['pn'] for l in cc if l['desc'] == 'LOJA TV'), [1, 2, 3], 'parcelamento replicado')
    eq(sorted(d.get('pluggyIgnored', {})), ['c-est', 'p-dup', 'p-fat'], 'desmarcados viram "não importar"')
    eq(d.get('pluggyLastSync'), '2026-11-26', 'marca d\'água avança só ao concluir')
    eq(d.get('syncRegrasFixo', {}).get('claro net'), 3, 'regra aprendida CLARO NET → Internet')
    app.nav('lanc')
    check(app.page.locator('#l-list button:has-text("Itaú")').count() == 1, 'chip da conta Itaú na lista')


@teste('Pluggy', 'sync repetido: nada novo, ignorados não voltam e podem ser restaurados', pluggy=fx.pluggy_itau,
       dados=fx.com_pluggy_configurado)
def t_pl_resync(app):
    app.abrir()
    sincronizar(app)
    app.esperar_modal('ov-sync')
    app.page.click('#sync-merge-btn')
    app.esperar_toast('importado')
    app.salvo()
    sincronizar(app)
    app.esperar_toast('Nenhuma transação nova')
    check(not app.modal('ov-sync'), 'não deve abrir preview vazio')
    app.page.click('#btn-ignorados')
    app.esperar_modal('ov-ignorados')
    check('Restaurar todos (3)' in app.texto('#ignorados-content'), app.texto('#ignorados-content'))
    app.page.click('#ignorados-content button:has-text("Restaurar") >> nth=0')
    check('Restaurar todos (2)' in app.texto('#ignorados-content'), 'um restaurado')
    eq(len(app.salvo()['pluggyIgnored']), 2, 'ignorados na nuvem')


@teste('Pluggy', 'regra aprendida liga sozinho; valor próximo vira sugestão "É esse"; pago por fora', pluggy=lambda: {
    'item': {'id': 'item-1', 'status': 'UPDATED', 'connector': 'Itaú'},
    'accounts': fx.pluggy_itau()['accounts'],
    'transactions': [
        {'plId': 'n1', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pagamento de Pix QR Code CLARO NET', 'amount': -112, 'date': '2026-11-15', 'category': ''},
        {'plId': 'n2', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pix enviado IMOBILIARIA NOVA', 'amount': -2510, 'date': '2026-11-10', 'category': ''},
    ]}, dados=lambda: fx.com_pluggy_configurado(syncRegrasFixo={'claro net': 3}))
def t_pl_regras(app):
    app.abrir()
    sincronizar(app)
    app.esperar_modal('ov-sync')
    app.page.click('.sy-tab:has-text("Todos")')
    claro = app.page.locator('.sy-row', has_text='CLARO NET').inner_text()
    check('Internet' in claro and 'regra aprendida' in claro, 'regra aplicada: %s' % claro)
    alug = app.page.locator('.sy-row', has_text='IMOBILIARIA NOVA')
    check('Aluguel?' in alug.inner_text(), 'sugestão por valor próximo: %s' % alug.inner_text())
    alug.locator('button:has-text("É esse")').click()
    check('você ligou' in app.page.locator('.sy-row', has_text='IMOBILIARIA NOVA').inner_text(), 'confirmado na linha')
    app.page.click('.sy-fixbar')
    app.esperar_modal('ov-sync-fixos')
    app.page.locator('#sync-fixos-content .sy-frow', has_text='Salário').locator('button:has-text("Pago por fora")').click()
    app.page.click('#sync-fixos-content .sbtn')
    app.page.click('#sync-merge-btn')
    app.esperar_toast('baixado')
    sup = {o['gid']: o for o in app.salvo()['ocorrs'] if o.get('sub')}
    eq((sup[1]['subVal'], sup[2]['subVal'], sup[3]['subVal']), (0, 2510, 112), 'pago por fora (0) / ligados (valor real)')


@teste('Pluggy', 'lista a classificar na nuvem: fechar no meio não perde nada; reabrir o app mostra o aviso', pluggy=fx.pluggy_itau,
       dados=lambda: fx.com_pluggy_configurado(pluggyLastSync='2026-11-01'))
def t_pl_pendentes(app):
    app.abrir()
    check(not app.visivel('#pend-banner'), 'sem pendentes, sem aviso')
    sincronizar(app)
    app.esperar_modal('ov-sync')
    eq(len(app.be.pendentes), 9, 'todas as transações novas foram para a nuvem')
    eq(app.db().get('pluggyLastSync'), '2026-11-26', 'marca d\'água avança quando os itens entram na lista')
    app.page.click('#ov-sync .cbtn')
    app.abrir()                                    # fecha e reabre o app
    app.page.wait_for_selector('#pend-banner', state='visible')
    check('9 transações do banco a classificar' in app.texto('#pend-banner'), app.texto('#pend-banner'))
    app.page.click('#pend-banner')
    app.esperar_modal('ov-sync')
    app.page.click('.sy-tab:has-text("Todos")')
    check('LOJA TV' in app.texto('#sync-content') and 'IMOBILIARIA LAR' in app.texto('#sync-content'), 'mesmos itens de volta')
    app.page.click('#sync-merge-btn')
    app.esperar_toast('importado')
    app.page.wait_for_function("()=>document.getElementById('pend-banner').style.display==='none'", timeout=5000)
    res = {k: r.get('resolucao') for k, r in app.be.pendentes.items()}
    eq(sorted(k for k, v in res.items() if v == 'ignorado'), ['c-est', 'p-dup', 'p-fat'], 'desmarcados → ignorado')
    eq(sorted(k for k, v in res.items() if v == 'importado'), ['c-ifood', 'c-tv1', 'p-alug', 'p-net', 'p-pix', 'p-sal'], 'marcados → importado')
    check(all(r.get('resolvido_por') == 'app' for r in app.be.pendentes.values()), 'autoria')


@teste('Pluggy', 'pendente que já está no pacotão é resolvido sozinho (gravação caiu no meio)',
       dados=lambda: fx.com_pluggy_configurado(lancs=fx.base_db()['lancs'] + [
           {'id': 801, 'desc': 'Pix enviado Joao Silva', 'val': 45, 'data': '2026-11-18', 'cat': 'Outros', 'tipo': 'e', 'sub': 'imp', 'plId': 'p-pix'}]))
def t_pl_pend_autoresolve(app):
    tx = {t['plId']: t for t in fx.pluggy_itau()['transactions']}
    for i, pid in enumerate(['p-pix', 'p-net']):
        app.be.pendentes[pid] = {'pl_id': pid, 'conta': {'id': 'acc-cc', 'type': 'BANK', 'banco': 'Itaú', 'plItemId': 'item-1'},
                                 'transacao': tx[pid], 'resolvido_em': None, '_ordem': i}
    app.abrir()
    app.page.wait_for_selector('#pend-banner', state='visible')
    check('1 transação do banco' in app.texto('#pend-banner'), 'conta só o que falta: %s' % app.texto('#pend-banner'))
    app.page.click('#pend-banner')
    app.esperar_modal('ov-sync')
    app.page.click('.sy-tab:has-text("Todos")')
    check('Joao Silva' not in app.texto('#sync-content'), 'já importado não volta à triagem')
    eq(app.be.pendentes['p-pix'].get('resolucao'), 'existente', 'resolvido como existente')


@teste('Pluggy', 'nuvem recusa a lista a classificar: avisa e não avança a marca d\'água', pluggy=fx.pluggy_itau,
       dados=lambda: fx.com_pluggy_configurado(pluggyLastSync='2026-11-01'))
def t_pl_pend_falha(app):
    app.abrir()
    app.be.falhar_pendentes = True
    sincronizar(app)
    app.esperar_toast('Não consegui guardar')
    check(not app.modal('ov-sync'), 'não abre a triagem')
    eq(app.db().get('pluggyLastSync'), '2026-11-01', 'marca d\'água')


@teste('Pluggy', 'conflito ao gravar a triagem: pendentes continuam pendentes', pluggy=fx.pluggy_itau,
       dados=fx.com_pluggy_configurado)
def t_pl_pend_conflito(app):
    app.abrir()
    sincronizar(app)
    app.esperar_modal('ov-sync')
    app.salvo()
    _gravacao_externa(app, 'Externo')
    app.page.click('#sync-merge-btn')
    app.esperar_toast('alterados em outro lugar')
    check(all(not r.get('resolvido_em') for r in app.be.pendentes.values()), 'nada marcado como resolvido')
    app.nav('dash')
    app.page.wait_for_selector('#pend-banner', state='visible')
    eq(app.js("()=>Object.keys(db.pluggyIgnored||{}).length+Object.keys(db.pluggySeen||{}).length"), 0,
       'nada da triagem descartada sobra na memória depois de recarregar')
    check('9 transações' in app.texto('#pend-banner'), 'aviso continua com tudo pendente: %s' % app.texto('#pend-banner'))


@teste('Pluggy', 'recuo da janela (dias) recalcula "a partir de" e a dica',
       dados=lambda: fx.com_pluggy_configurado(pluggyLastSync='2026-11-20'))
def t_pl_buffer(app):
    app.abrir()
    app.nav('cfg')
    eq(app.page.input_value('#sync-from'), '2026-11-10', 'padrão = última sync − 10 dias')
    app.page.fill('#sync-buffer', '5')
    eq(app.page.input_value('#sync-from'), '2026-11-15', 'recuo de 5 dias')
    check('Última sincronização: 20/11/2026' in app.texto('#sync-hint'), app.texto('#sync-hint'))
    eq(app.salvo().get('pluggyBufferDias'), 5, 'recuo salvo')


@teste('Pluggy', 'remover conexão mantém lançamentos importados', pluggy=fx.pluggy_itau,
       dados=lambda: fx.com_pluggy_configurado(contas=[{'id': 60, 'nome': 'Itaú', 'plAccId': 'acc-cc', 'itemId': 'item-1'}]))
def t_pl_remover(app):
    app.abrir()
    app.nav('cfg')
    app.page.click('button:has-text("Configurar contas")')
    app.page.wait_for_selector('#imp-cfg-content button:has-text("✕")')
    app.page.click('#imp-cfg-content button:has-text("✕")')
    app.confirmar()
    app.esperar_toast('Conexão removida')
    d = app.salvo()
    eq((d['pluggyItems'], d['pluggyAccs'], d['contas']), ([], {}, []), 'conexão removida')
    eq(len([l for l in d['lancs'] if l['sub'] != 'fat']), 3, 'lançamentos mantidos')


@teste('Evolução', 'corrigir parcela muda a série inteira', dados=_sofa)
def t_recat_serie(app):
    app.abrir()
    app.nav('evo')
    app.page.click('#evo-mes .it:has-text("Sofá")')
    app.esperar_modal('ov-recat')
    check('3 parcelas' in app.texto('#recat-content'), 'avisa que vale para a série')
    app.page.click('#recat-cats button:has-text("Lazer")')
    app.page.click('#recat-content .sbtn')
    app.esperar_toast('Categoria atualizada')
    eq({l['cat'] for l in app.salvo()['lancs'] if l.get('pid') == 200}, {'Lazer'}, 'todas as parcelas')


# ═════════════════════════════════════════════════════════
# EVOLUÇÃO
# ═════════════════════════════════════════════════════════
@teste('Evolução', 'gráfico de 12 meses, detalhamento por mês, família fora, filtro receita')
def t_evo(app):
    app.abrir()
    app.nav('evo')
    eq(app.page.locator('#evo-content svg rect').count(), 12, '12 colunas clicáveis')
    t = app.texto('#evo-content')
    check('Novembro 2026' in t and 'Mercado' in t and 'Restaurante' in t and 'Presente mae' not in t, 'drill de Novembro: %s' % t[-300:])
    app.page.locator('#evo-content svg rect').nth(10).click()
    t = app.texto('#evo-content')
    check('Outubro 2026' in t and 'Farmácia' in t, 'drill de Outubro')
    app.page.click('#evo-tipo button:has-text("Receitas")')
    app.page.locator('#evo-content svg rect').nth(11).click()
    check('Freela' in app.texto('#evo-content'), 'receitas de Novembro')


@teste('Evolução', 'não segue o mês do topo; categorias lado a lado filtram o gráfico com um toque')
def t_evo_cats(app):
    app.abrir()
    app.page.click('#mprev')
    app.page.click('#mprev')
    app.nav('evo')
    check('Novembro 2026' in app.texto('#evo-mes'), 'janela termina no ciclo de hoje, não no mês do topo')
    cats = app.texto('#evo-cats')
    check('Alimentação' in cats and 'Transporte' in cats and 'Saúde' in cats, 'todas as categorias listadas: %s' % cats)
    app.page.click('#evo-cats .evo-cat:has-text("Alimentação")')
    t = app.texto('#evo-mes')
    check('Mercado' in t and 'Restaurante' in t and 'Uber' not in t, 'filtrado por Alimentação: %s' % t)
    app.page.click('#evo-cats .evo-cat:has-text("Alimentação")')
    check('Uber' in app.texto('#evo-mes'), 'segundo toque limpa o filtro')


@teste('Evolução', 'toque no lançamento troca categoria e marca compra do cartão como Família')
def t_evo_recat(app):
    app.abrir()
    app.nav('evo')
    app.page.click('#evo-mes .it:has-text("Restaurante")')
    app.esperar_modal('ov-recat')
    app.page.click('#recat-cats button:has-text("Lazer")')
    app.page.click('#recat-tit button:has-text("Família")')
    app.page.click('#recat-content .sbtn')
    app.esperar_toast('Categoria atualizada')
    cc = [l for l in app.salvo()['ccLancs'] if l['id'] == 21][0]
    eq((cc['cat'], cc['titular']), ('Lazer', 'fam'), 'categoria e titular gravados')
    check('Restaurante' not in app.texto('#evo-mes'), 'gasto da família sai da Evolução')
    app.page.click('#evo-mes .it:has-text("Mercado")')
    app.esperar_modal('ov-recat')
    check(not app.visivel('#recat-tit'), 'lançamento de conta não tem Eu/Família')


# ═════════════════════════════════════════════════════════
# DASHBOARD CLICÁVEL
# ═════════════════════════════════════════════════════════
@teste('Dashboard', 'cards, donut e top 10 abrem o detalhe; cartão leva à fatura')
def t_dash_detalhe(app):
    app.abrir()
    app.page.click('#d-exp-card')
    app.esperar_modal('ov-det')
    t = app.texto('#det-content')
    check('Aluguel' in t and 'Mercado' in t, 'despesas do ciclo: %s' % t)
    app.page.click('#det-content .cbtn:has-text("Fechar")')
    app.page.click('#proj-donut .tap:has-text("Alimentação")')
    app.esperar_modal('ov-det')
    t = app.texto('#det-content')
    check('Mercado' in t and 'Restaurante' in t and 'Uber' not in t and 'R$ 500,00' in t, 'detalhe de Alimentação: %s' % t)
    app.page.click('#det-content .it:has-text("Mercado")')
    app.esperar_modal('ov-recat')
    app.page.click('#recat-cats button:has-text("Saúde")')
    app.page.click('#recat-content .sbtn')
    app.esperar_toast('Categoria atualizada')
    check('Mercado' not in app.texto('#det-content'), 'detalhe atualiza na hora')
    eq([l['cat'] for l in app.salvo()['lancs'] if l['desc'] == 'Mercado'], ['Saúde'], 'gravado')
    app.page.click('#det-content .cbtn:has-text("Ver os últimos 12 meses")')
    app.page.wait_for_selector('#pg-evo.on')
    check('Alimentação ✕' in app.texto('#evo-content'), 'Evolução já filtrada pela categoria')
    app.nav('dash')
    app.page.click('#d-cc-card .tap')
    app.page.wait_for_selector('#pg-cc.on')
    check(app.visivel('#cc-fatura-wrap'), 'abre a fatura do cartão')


# ═════════════════════════════════════════════════════════
# CONFIGURAÇÕES
# ═════════════════════════════════════════════════════════
@teste('Config', 'ciclo personalizado dia 25 com recuo para dia útil e âncora manual')
def t_cfg_ciclo(app):
    app.abrir()
    app.nav('cfg')
    app.page.select_option('#cfg-modelo', 'custom')
    app.page.fill('#cfg-dia', '25')
    check(app.page.is_checked('#cfg-util'), 'antecipar dia útil vem ligado')
    app.page.click('#pg-cfg .card:has-text("Ciclo Financeiro") .sbtn >> text=Salvar configurações')
    app.esperar_toast('Configurações salvas')
    eq(app.salvo()['cfg'], {'modelo': 'custom', 'diaInicio': 25, 'anteciparUtil': True}, 'cfg salva')
    # 25/10/2026 é domingo → ciclo de Novembro começa sexta 23/10
    eq(app.mes_label(), '23 Out – 24 Nov 2026', 'ciclo de Novembro')
    app.ir_mes(-1)
    eq(app.mes_label(), '25 Set – 22 Out 2026', 'Outubro termina na véspera do início de Novembro')
    # âncora manual: Novembro começa em 26/10
    app.ir_mes(1)
    app.nav('cfg')
    app.page.fill('#cfg-ini-ciclo', '2026-10-26')
    app.page.click('button:has-text("Definir")')
    app.esperar_toast('Início do ciclo ajustado')
    eq(app.salvo()['cfg'].get('iniCiclo'), {'2026-11': '2026-10-26'}, 'âncora gravada')
    eq(app.mes_label(), '26 Out – 24 Nov 2026', 'ciclo ajustado')
    app.page.click('#cfg-ancoras button')
    eq(app.mes_label(), '23 Out – 24 Nov 2026', 'âncora removida volta à regra')


@teste('Config', 'ciclo: dia fora de 2–28 é recusado')
def t_cfg_valid(app):
    app.abrir()
    app.nav('cfg')
    app.page.select_option('#cfg-modelo', 'custom')
    app.page.fill('#cfg-dia', '30')
    app.page.click('text=Salvar configurações')
    app.esperar_toast('Informe um dia entre 2 e 28')


@teste('Config', 'categorias: adicionar, duplicada, renomear em tudo, excluir com reatribuição')
def t_cfg_cats(app):
    app.abrir()
    app.nav('cfg')
    app.page.fill('#nce', 'Pets')
    app.page.click('#nce + button')
    check('Pets' in app.texto('#ce'), 'categoria adicionada')
    app.page.fill('#nce', 'Moradia')
    app.page.click('#nce + button')
    app.esperar_toast('Já existe')
    # renomear Alimentação → Comida (lançamento + cartão)
    app.page.click('#ce .catrow:has-text("Alimentação")')
    app.esperar_modal('ov-editcat')
    check('Usada por 2 registros' in app.texto('#editcat-hint'), app.texto('#editcat-hint'))
    app.page.fill('#editcat-nome', 'Comida')
    app.page.click('#editcat-pane .sbtn >> nth=0')
    app.esperar_toast('Categoria renomeada')
    ce = app.texto('#ce')
    check('Comida' in ce and 'Alimentação' not in ce, 'lista de categorias na tela deve refletir o novo nome (senão tocar numa linha abre a categoria errada): %s' % ce.replace('\n', ' '))
    d = app.salvo()
    check('Comida' in d['catsE'] and 'Alimentação' not in d['catsE'], 'lista de categorias')
    eq([l['cat'] for l in d['lancs'] if l['desc'] == 'Mercado'], ['Comida'], 'lançamento renomeado')
    eq([l['cat'] for l in d['ccLancs'] if l['desc'] == 'Restaurante'], ['Comida'], 'gasto no cartão renomeado')
    # excluir Moradia (2 fixos) movendo para Outros
    app.page.click('#ce .catrow:has-text("Moradia")')
    app.page.click('#editcat-pane button:has-text("Excluir categoria")')
    check('usada por 2 registros' in app.texto('#delcat-msg'), app.texto('#delcat-msg'))
    app.page.select_option('#delcat-target', 'Outros')
    app.page.click('#delcat-pane .sbtn')
    app.esperar_toast('Categoria excluída')
    d = app.salvo()
    check('Moradia' not in d['catsE'], 'removida')
    eq({f['cat'] for f in d['fixos'] if f['tipo'] == 'e'}, {'Outros'}, 'fixos reatribuídos')
    # excluir sem uso: sem seletor
    app.page.click('#ce .catrow:has-text("Pets")')
    app.page.click('#editcat-pane button:has-text("Excluir categoria")')
    check(not app.visivel('#delcat-reassign-wrap'), 'sem uso não pede destino')
    app.page.click('#delcat-pane .sbtn')
    check('Pets' not in app.salvo()['catsE'], 'Pets removida')


@teste('Config', 'reservas: criar cofrinho, entrada, saída, rendimento e excluir')
def t_cfg_cofrinhos(app):
    app.abrir()
    app.nav('cfg')
    check('Total poupado: ' + brl(1000) in app.texto('#cof-total'), app.texto('#cof-total'))
    app.page.click('button:has-text("+ Cofrinho")')
    app.page.fill('#cof-cad-nome', 'Reserva')
    app.page.click('#ov-cof-cad .sbtn')
    app.page.click('#cof-list >> text=Reserva')
    app.esperar_modal('ov-cof-detalhe')
    for tipo, val in [('Entrada', '500'), ('Saída', '120')]:
        app.page.click('#cof-detalhe-content button:has-text("%s")' % tipo)
        app.esperar_modal('ov-cof-mov')
        check(app.texto('#ov-cof-mov') and app.js("()=>getComputedStyle(document.getElementById('ov-cof-mov')).zIndex") == '110', 'z-index 110')
        app.page.fill('#cof-mov-val', val)
        app.page.fill('#cof-mov-desc', tipo)
        app.page.click('#ov-cof-mov .sbtn')
    check(brl(380) in app.texto('#cof-detalhe-content'), 'saldo 500 − 120')
    app.page.click('#ov-cof-detalhe .cbtn')
    # rendimento: saldo real 1.400 → +20 no cofrinho escolhido
    app.page.click('button:has-text("Rendimento")')
    app.page.fill('#cof-rend-input', '1400')
    check('+' + brl(20) in app.texto('#cof-rend-diff'), app.texto('#cof-rend-diff'))
    app.page.select_option('#cof-rend-cof', label='Férias')
    app.page.click('#ov-cof-rendimento .sbtn')
    app.esperar_toast('Rendimento de ' + brl(20))
    d = app.salvo()
    sal = lambda nome: sum(m['val'] for m in d['cofrinhoMovs'] if m['cofId'] == [c for c in d['cofrinhos'] if c['nome'] == nome][0]['id'])
    eq((sal('Férias'), sal('Reserva')), (1020, 380), 'saldos calculados pelos movimentos')
    # excluir cofrinho
    app.page.click('#cof-list >> text=Reserva')
    app.page.click('#cof-detalhe-content button:has-text("🗑")')
    app.confirmar()
    d = app.salvo()
    check(not [c for c in d['cofrinhos'] if c['nome'] == 'Reserva'], 'cofrinho excluído')
    check(all(m['cofId'] == 1 for m in d['cofrinhoMovs']), 'movimentos excluídos junto')


@teste('Config', 'log de atividade registra ações e pode ser limpo')
def t_cfg_log(app):
    app.abrir()
    novo_lanc(app, 'Teste log', 5, '2026-11-10')
    app.esperar_toast('Salvo')
    app.nav('cfg')
    check('lanc_add' in app.texto('#log-entries'), 'ação registrada')
    app.page.click('button:has-text("Limpar log")')
    check('Nenhum registro' in app.texto('#log-entries'), 'log limpo')


@teste('Config', 'backup: exportar baixa o db e restaurar substitui os dados')
def t_cfg_backup(app):
    app.abrir()
    app.nav('cfg')
    with app.page.expect_download() as dl:
        app.page.click('button:has-text("Exportar backup")')
    eq(dl.value.suggested_filename, 'financas-backup-teste@exemplo.com-2026-11-26.json', 'nome do arquivo')
    exp = json.loads(open(dl.value.path(), encoding='utf8').read())
    eq([l['desc'] for l in exp['lancs']][:3], ['Mercado', 'Freela', 'Farmácia'], 'conteúdo exportado')
    novo = fx.vazio()
    novo['lancs'] = [{'id': 1, 'desc': 'Restaurado', 'val': 1, 'data': '2026-11-01', 'cat': 'Outros', 'tipo': 'e', 'sub': 'av'}]
    app.nav('cfg')
    escolher_arquivo(app, lambda: app.page.click('button:has-text("Restaurar de arquivo")'), 'b.json', json.dumps(novo), 'application/json')
    app.confirmar()
    app.esperar_toast('Backup restaurado')
    eq([l['desc'] for l in app.be.ultimo_salvo()['lancs']], ['Restaurado'], 'dados substituídos na nuvem')


@teste('Config', 'chaves da API: cria mostrando o token uma vez (só o hash vai p/ a nuvem) e revoga')
def t_cfg_api_chaves(app):
    import hashlib
    app.abrir()
    app.nav('cfg')
    app.page.wait_for_selector('#api-chaves:has-text("Nenhuma chave ativa")')
    app.page.click('button:has-text("Criar chave")')
    app.esperar_toast('Dê um nome')
    eq(app.be.api_clientes, [], 'sem nome não cria')
    app.page.fill('#api-nome', 'smith <b>')
    app.page.click('button:has-text("Criar chave")')
    app.esperar_modal('ov-api-token')
    token = app.texto('#api-token-txt').strip()
    check(re.fullmatch(r'ff_[0-9a-f]{64}', token), 'formato do token: %r' % token)
    c = app.be.api_clientes[0]
    eq(c['token_hash'], hashlib.sha256(token.encode()).hexdigest(), 'só o SHA-256 é gravado')
    check(token not in json.dumps(app.be.api_clientes), 'token em claro nunca vai p/ a nuvem')
    eq((c['nome'], c['escopos'], c['user_id']), ('smith <b>', ['ler'], app.js('()=>currentUser.id')), 'nome, escopo só leitura, dono')
    app.page.click('#ov-api-token button:has-text("Fechar")')
    eq(app.texto('#api-token-txt'), '', 'token some da tela ao fechar')
    app.page.wait_for_selector('#api-chaves:has-text("smith <b>")')
    check(app.page.locator('#api-chaves b').count() == 0, 'nome escapado (escHtml)')
    app.page.click('#api-chaves button:has-text("Revogar")')
    app.confirmar()
    app.esperar_toast('Chave revogada')
    check(app.be.api_clientes[0]['revogado_em'], 'revogado_em preenchido')
    app.page.wait_for_selector('#api-chaves:has-text("Nenhuma chave ativa")')


@teste('Config', 'chaves da API: permissões marcadas viram escopos (classificar, sugerir)')
def t_cfg_api_escopos(app):
    app.abrir()
    app.nav('cfg')
    app.page.fill('#api-nome', 'smith')
    app.page.check('#api-esc-classificar')
    app.page.check('#api-esc-sugerir')
    app.page.click('button:has-text("Criar chave")')
    app.esperar_modal('ov-api-token')
    eq(app.be.api_clientes[0]['escopos'], ['ler', 'classificar', 'sugerir'], 'escopos')
    app.page.click('#ov-api-token button:has-text("Fechar")')
    check(not app.page.is_checked('#api-esc-classificar'), 'caixas voltam desmarcadas')


def _sug(i, tipo, alvo, dados, motivo):
    return {'id': 'sug-%d' % i, 'autor': 'smith', 'tipo': tipo, 'alvo': alvo, 'dados': dados, 'motivo': motivo,
            'status': 'aberta', 'criado_em': '2026-11-26T10:00:00Z'}


@teste('API', 'sugestões: aviso no painel; aceitar aplica e salva antes de marcar; recusar não muda nada')
def t_sugestoes(app):
    app.be.sugestoes = [
        _sug(1, 'recategorizar', {'lancamento': 'k21'}, {'categoria': 'Lazer'}, 'Restaurante de fim de semana'),
        _sug(2, 'nova_categoria', None, {'nome': 'Pets', 'tipo': 'despesa'}, 'Ração todo mês'),
        _sug(3, 'outro', None, {}, 'Seu seguro vence semana que vem'),
        _sug(4, 'recategorizar', {'lancamento': 'c999'}, {'categoria': 'Lazer'}, 'Sumiu'),
    ]
    app.abrir()
    app.page.wait_for_selector('#sug-banner:has-text("4 sugestões")')
    check('smith' in app.texto('#sug-banner'), app.texto('#sug-banner'))
    app.page.click('#sug-banner')
    app.esperar_modal('ov-sugestoes')
    card = app.page.locator('[data-sug="sug-1"]')
    check('Restaurante' in card.inner_text() and 'Lazer' in card.inner_text(), card.inner_text())
    n_antes = len(app.be.patches)
    card.locator('button:has-text("Aceitar")').click()
    app.esperar_toast('Sugestão aplicada')
    eq([l['cat'] for l in app.be.ultimo_salvo()['ccLancs'] if l['id'] == 21], ['Lazer'], 'recategorizado e salvo')
    check(len(app.be.patches) > n_antes, 'salvou')
    eq(app.be.sugestoes[0]['status'], 'aceita', 'marcada aceita')
    app.page.locator('[data-sug="sug-2"] button:has-text("Recusar")').click()
    app.esperar_toast('Sugestão recusada')
    eq(app.be.sugestoes[1]['status'], 'recusada', 'marcada recusada')
    check('Pets' not in app.js('()=>db.catsE'), 'recusar não cria a categoria')
    app.page.locator('[data-sug="sug-4"] button:has-text("Aceitar")').click()
    app.esperar_toast('não existe mais')
    eq(app.be.sugestoes[3]['status'], 'aberta', 'alvo sumido: continua aberta p/ recusar')
    app.page.locator('[data-sug="sug-3"] button:has-text("Ok, visto")').click()
    app.esperar_toast('marcada como vista')
    eq(app.be.sugestoes[2]['status'], 'aceita', 'recado visto')


def _feito_pelo_smith():
    d = fx.base_db()
    d['lancs'].append({'id': 50, 'desc': 'PADARIA', 'val': 12.5, 'data': '2026-11-25', 'cat': 'Alimentação', 'tipo': 'e', 'sub': 'imp', 'plId': 'tx1', 'autor': 'smith'})
    d['ajustesExternos'] = [{'ts': '2026-11-26T11:00:00Z', 'desc': 'importou "PADARIA" (12,50)', 'autor': 'smith'}]
    return d


@teste('API', 'o que o Smith resolveu pela API aparece com "feito por: smith" (aviso, log e linha)', dados=_feito_pelo_smith)
def t_autoria_api(app):
    app.abrir()
    app.esperar_toast('Feito por smith: importou "PADARIA"')
    check(any(e.get('action') == 'ajuste_externo' and (e.get('data') or {}).get('autor') == 'smith'
              for e in app.js("()=>JSON.parse(localStorage.getItem('ff_log')||'[]')")), 'log com autor')
    app.nav('lanc')
    check('🤖 smith' in linha(app, '#l-list', 'PADARIA').inner_text(), 'linha marcada')


@teste('Config', 'restaurar arquivo inválido é recusado sem alterar dados')
def t_cfg_backup_invalido(app):
    app.abrir()
    app.nav('cfg')
    escolher_arquivo(app, lambda: app.page.click('button:has-text("Restaurar de arquivo")'), 'b.json', '{"x":1}', 'application/json')
    app.esperar_toast('Não parece um backup')
    eq(len([l for l in app.db()['lancs'] if l['sub'] != 'fat']), 3, 'dados intactos')


# ═════════════════════════════════════════════════════════
# MIGRAÇÕES / INVARIANTES
# ═════════════════════════════════════════════════════════
@teste('Migrações', 'reparos rodam uma vez e gravam as flags', dados=lambda: {k: v for k, v in fx.base_db().items()
                                                                              if not k.startswith('mig')})
def t_migracoes(app):
    app.abrir()
    d = app.be.patches[0]
    for f in ['migParcCSV', 'migReconcParc2', 'migDedupCase', 'migCicloUtil1', 'migFixoVinc1']:
        eq(d.get(f), 1, 'flag %s gravada' % f)
    eq(len(d['lancs']) - len([l for l in d['lancs'] if l['sub'] == 'fat']), 3, 'sem lançamentos criados indevidamente')


def _vinculos_antigos():
    """Ciclo dia 25, dados como o import antigo deixava: supressões no mês-calendário (Agosto) para
    débitos de 25/08 (ciclo de Setembro) e débitos ligados ao fixo errado (Claro → Theo, ...)."""
    fixos = [{'id': i, 'gid': i, 'desc': d, 'val': v, 'dia': 25, 'cat': c, 'tipo': t, 'ini': '2026-01', 'fim': None}
             for i, d, v, c, t in [(1, 'Salário', 10000, 'Salário', 'r'), (2, 'Celular', 104.9, 'Casa', 'e'),
                                   (3, 'Theo', 250, 'Theo', 'e'), (4, 'Conta luz', 400, 'Casa', 'e')]]
    def imp(i, data, desc, val, cat, sub_gid=None, tipo='e'):
        l = {'id': i, 'desc': desc, 'val': val, 'data': data, 'cat': cat, 'tipo': tipo, 'sub': 'imp'}
        if sub_gid:
            l['subGid'] = sub_gid
        return l
    lancs = [imp(10, '2026-08-25', 'Pagamento de Pix QR Code CLARO', 104.9, 'Assinaturas', 3),
             imp(11, '2026-08-25', 'TED enviada REGIS SANTOS', 250, 'Theo', 4),
             imp(12, '2026-08-25', 'Pagamento de Pix QR Code CPFL', 395.44, 'Casa', 2),
             imp(13, '2026-08-25', 'Compra débito JOCEMAR', 141.4, 'Supermercado', 3),
             imp(14, '2026-08-25', 'Salário EMPRESA', 10000, 'Salário', tipo='r')]
    def sup(i, gid, val):
        return {'id': i, 'gid': gid, 'mk': '2026-08', 'desc': '', 'val': 0, 'dia': 0, 'cat': '', 'tipo': '', 'deleted': True, 'sub': True, 'subVal': val}
    ocorrs = [sup(1, 3, 104.9), sup(2, 4, 250), sup(3, 2, 395.44),
              {'id': 4, 'gid': 1, 'mk': '2026-08', 'desc': '', 'val': 0, 'dia': 0, 'cat': '', 'tipo': '', 'deleted': True}]
    return fx.base_db(cfg={'modelo': 'custom', 'diaInicio': 25}, fixos=fixos, lancs=lancs, ocorrs=ocorrs,
                      cartoes=[], ccLancs=[], noid=10, catsE=fx.CATS_E + ['Casa', 'Theo', 'Assinaturas', 'Supermercado'])


@teste('Migrações', 'reparo v131: baixa vai p/ o ciclo certo, débito religado ao fixo certo, sem contar em dobro',
       dados=_vinculos_antigos)
def t_mig_vinculos(app):
    app.abrir()
    d = app.be.patches[0]
    eq(d.get('migFixoVinc1'), 1, 'flag gravada')
    vinc = {l['desc']: l.get('subGid') for l in d['lancs']}
    eq(vinc, {'Pagamento de Pix QR Code CLARO': 2, 'TED enviada REGIS SANTOS': 3, 'Pagamento de Pix QR Code CPFL': 4,
              'Compra débito JOCEMAR': None, 'Salário EMPRESA': 1}, 'cada débito no fixo certo; mercado desligado')
    sete = {o['gid']: o.get('subVal') for o in d['ocorrs'] if o['mk'] == '2026-09' and o['deleted']}
    eq(sete, {1: 10000, 2: 104.9, 3: 250, 4: 395.44}, 'baixas no ciclo de Setembro (25/08–24/09)')
    # Setembro na tela: só os valores reais (sem fixo previsto somado de novo)
    app.ir_mes(-3)
    check('Set' in app.mes_label(), app.mes_label())
    check(brl(10000) in app.texto('#d-rec'), 'receita de Setembro = salário real: %s' % app.texto('#d-rec'))
    check(brl(891.74) in app.texto('#d-exp'), 'despesa de Setembro = débitos reais: %s' % app.texto('#d-exp'))
