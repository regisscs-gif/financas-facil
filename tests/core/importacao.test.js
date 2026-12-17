// Testes do core/ (etapa 2): sincronização Pluggy, categorias, migrações e comandos.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../core/index.js';

const eq = assert.deepEqual;
const CUSTOM25 = {modelo:'custom', diaInicio:25};

function novoDb(over){
  return Object.assign({lancs:[], fixos:[], ocorrs:[], cartoes:[], ccLancs:[], contas:[], cofrinhos:[], cofrinhoMovs:[],
    catsR:['Salário','Outros'], catsE:['Moradia','Alimentação','Internet','Outros','Lazer'],
    cfg:{modelo:'cal', diaInicio:1}, nid:100, noid:500,
    pluggyAccs:{'acc-cc':{tipo:'BANK', incluir:true, configurado:true}, 'acc-card':{tipo:'CREDIT', ccId:7, configurado:true}},
    cartoes:[{id:7, nome:'Nubank', fecha:10, vence:17}]}, over||{});
}
const tx = (o) => Object.assign({accountId:'acc-cc', accountType:'BANK', category:''}, o);
const card = (o) => Object.assign({accountId:'acc-card', accountType:'CREDIT', category:''}, o);

function preparar(db, transactions){
  const ix = core.indicesSync(db);
  const r = core.buildSyncCandidates(db, {accounts:[{id:'acc-cc', banco:'Itaú', plItemId:'item-1'}], transactions}, ix.existing, ix.existDV);
  core.aplicarRegrasCat(db, r.candidates);
  return r;
}

// ── chaves ──
test('regraKey tira o meio de pagamento, números e fica com 3 palavras', () => {
  eq(core.regraKey('Pagamento de Pix QR Code CLARO NET'), 'claro net');
  eq(core.regraKey('PIX ENVIADO Joao da Silva Santos 123'), 'joao da silva');
  eq(core.regraKey('Boleto CONDOMINIO ED. SOL'), 'condominio ed sol');
});

// ── candidatos e dedup ──
test('inv 15: direção — conta pelo sinal; cartão sempre despesa, exceto estorno/pagamento', () => {
  const {candidates:c} = preparar(novoDb(), [
    tx({plId:'a', description:'Salario', amount:5000, date:'2026-11-05'}),
    tx({plId:'b', description:'Mercado', amount:-80, date:'2026-11-06'}),
    tx({plId:'c', description:'Pagamento fatura cartao', amount:-900, date:'2026-11-07'}),
    card({plId:'d', description:'IFOOD', amount:64.9, date:'2026-11-03'}),
    card({plId:'e', description:'IFOOD', amount:-30, date:'2026-11-04'}),
    card({plId:'f', description:'Estorno compra', amount:-20, date:'2026-11-07'}),
  ]);
  eq(c.map(x => [x.plId, x.target, x.tipo, x.flag, x.checked]), [
    ['a', 'lancs', 'r', null, true], ['b', 'lancs', 'e', null, true], ['c', 'lancs', 'e', 'card_payment', false],
    ['d', 'cc', undefined, null, true], ['e', 'cc', undefined, null, true], ['f', 'cc', undefined, 'card_credit', false]]);
  eq(c.map(x => x.val), [5000, 80, 900, 64.9, 30, 20]);
});

test('inv 15: dedup por plId (importado, visto, ignorado) e possível duplicata por data+valor', () => {
  const db = novoDb({
    lancs:[{id:1, sub:'imp', tipo:'e', desc:'X', val:10, data:'2026-11-01', plId:'ja'},
           {id:2, sub:'av', tipo:'e', desc:'Mercado do bairro', val:300, data:'2026-11-12'}],
    pluggySeen:{'visto':true}, pluggyIgnored:{'ign':{desc:'Y'}},
  });
  const r = preparar(db, [
    tx({plId:'ja', description:'X', amount:-10, date:'2026-11-01'}),
    tx({plId:'visto', description:'Z', amount:-1, date:'2026-11-01'}),
    tx({plId:'ign', description:'Y', amount:-2, date:'2026-11-01'}),
    tx({plId:'dup', description:'COMPRA MERCADO BOM', amount:-300, date:'2026-11-12'}),
  ]);
  eq(r.skipped, 3);
  eq(r.candidates.map(c => [c.plId, c.flag, c.dupOf, c.checked]), [['dup', 'ja_existe', 'Mercado do bairro', false]]);
});

test('parcelamento no cartão vira um candidato; a aplicação replica a série e não duplica', () => {
  const db = novoDb();
  const r = preparar(db, [
    card({plId:'t2', description:'LOJA TV 2/3', amount:300, date:'2026-12-04', installment:{n:2, total:3}}),
    card({plId:'t1', description:'LOJA TV 1/3', amount:300, date:'2026-11-04', installment:{n:1, total:3}}),
  ]);
  eq(r.candidates.map(c => [c.desc, c.data, c.installmentGroup.total, c.plIds]), [['LOJA TV', '2026-11-04', 3, ['t2', 't1']]]);
  core.aplicarTriagem(db, r.candidates, [], [], '2026-11-26');
  eq(db.ccLancs.map(l => [l.pn, l.data, l.sub]), [[1, '2026-11-04', 'pa'], [2, '2026-12-04', 'pa'], [3, '2027-01-04', 'pa']]);
  eq(Object.keys(db.pluggySeen).sort(), ['t1', 't2']);
  // de novo (ex.: parcela 3 chega depois): nada é recriado
  const r2 = preparar(db, [card({plId:'t3', description:'LOJA TV 3/3', amount:300, date:'2027-01-04', installment:{n:3, total:3}})]);
  core.aplicarTriagem(db, r2.candidates, [], [], '2026-11-26');
  eq(db.ccLancs.length, 3);
});

test('categoria aprendida só é aplicada se ainda existir', () => {
  const db = novoDb({syncRegrasCat:{'e|padaria pao quente': 'Alimentação', 'e|cinema': 'Removida'}});
  const {candidates:c} = preparar(db, [tx({plId:'a', description:'PADARIA PAO QUENTE', amount:-10, date:'2026-11-01'}),
                                        tx({plId:'b', description:'CINEMA', amount:-30, date:'2026-11-01', category:'Entertainment'})]);
  eq(c.map(x => [x.cat, !!x.catRegra, x.catOrig]), [['Alimentação', true, 'Alimentação'], ['Lazer', false, 'Lazer']]);
});

// ── fixos ──
function dbFixos(){
  return novoDb({cfg:{...CUSTOM25},
    fixos:[{id:1, gid:1, desc:'Claro', val:104.9, dia:15, cat:'Internet', tipo:'e', ini:'2026-01', fim:null},
           {id:2, gid:2, desc:'Aluguel', val:2500, dia:10, cat:'Moradia', tipo:'e', ini:'2026-01', fim:null},
           {id:3, gid:3, desc:'Salário', val:10000, dia:25, cat:'Salário', tipo:'r', ini:'2026-01', fim:null}]});
}

test('inv 16: vínculo automático por valor exato; o fixo é do CICLO da transação', () => {
  const db = dbFixos();
  const {candidates:c} = preparar(db, [tx({plId:'net', description:'Pix QR Code CLARO NET', amount:-104.9, date:'2026-10-26'}),
                                        tx({plId:'alug', description:'Pix IMOBILIARIA', amount:-2400, date:'2026-11-10'})]);
  const sup = core.montarFixosSup(db, c, [], []);
  eq(c[0]._mk, '2026-11', '26/10 já é o ciclo de Novembro (dia 25)');
  eq([c[0].fx, c[0].fxSrc, c[0].cat], ['1|2026-11', 'auto', 'Internet']);
  eq(c[1].fx, undefined, 'valor diferente não liga sozinho');
  eq(core.sugestoesFixo(c[1], c, sup).map(f => f.gid), [], 'fora dos 2%/R$1');
  core.aplicarTriagem(db, c, sup, [], '2026-11-26');
  const o = db.ocorrs.find(x => x.gid === 1);
  eq([o.mk, o.deleted, o.sub, o.subVal], ['2026-11', true, true, 104.9]);
  eq(db.lancs.find(l => l.plId === 'net').subGid, 1);
  eq(db.syncRegrasFixo, {'claro net': 1}, 'aprendeu a regra');
});

test('regra aprendida liga dentro de ±30% e respeita o tipo; valor exato ambíguo não liga', () => {
  const db = dbFixos();
  db.syncRegrasFixo = {'imobiliaria': 2};
  db.fixos.push({id:4, gid:4, desc:'Escola', val:2500, dia:5, cat:'Outros', tipo:'e', ini:'2026-01', fim:null});
  const {candidates:c} = preparar(db, [tx({plId:'alug', description:'Pix IMOBILIARIA', amount:-2600, date:'2026-11-10'}),
                                        tx({plId:'x', description:'TED FULANO', amount:-2500, date:'2026-11-11'})]);
  const sup = core.montarFixosSup(db, c, [], []);
  eq([c[0].fx, c[0].fxSrc], ['2|2026-11', 'regra']);
  eq(c[1].fx, '4|2026-11', 'sobrou um só fixo de 2500 livre → liga');
  db.syncRegrasFixo = {'imobiliaria': 2};
  const r2 = preparar(db, [tx({plId:'y', description:'Pix IMOBILIARIA', amount:-5000, date:'2026-11-10'})]);
  core.montarFixosSup(db, r2.candidates, [], []);
  eq(r2.candidates[0].fx, undefined, 'regra não liga valor 2x maior');
});

test('pago por fora suprime sem vínculo (subVal 0); desmarcados vão para pluggyIgnored; marca d\'água = hoje', () => {
  const db = dbFixos();
  const {candidates:c} = preparar(db, [tx({plId:'p1', description:'PADARIA', amount:-10, date:'2026-11-12'}),
                                        tx({plId:'p2', description:'LIXO', amount:-5, date:'2026-11-12'})]);
  const sup = core.montarFixosSup(db, c, [], []);
  sup.find(f => f.gid === 2).fora = true;
  c[1].checked = false;
  const r = core.importarTriagem(db, {cands:c, fixosSup:sup, ancoras:[], hoje:'2026-11-26'});
  eq([r.ok, r.lancs, r.fixosSup, r.ignorados], [true, 1, 1, 1]);
  eq(db.ocorrs.find(o => o.gid === 2).subVal, 0);
  eq(db.pluggyIgnored.p2, {desc:'LIXO', val:5, data:'2026-11-12', target:'lancs'});
  eq(db.pluggyLastSync, '2026-11-26');
  eq(db.contas.map(x => [x.nome, x.plAccId]), [['Itaú', 'acc-cc']]);
});

test('âncora marcada muda o ciclo da prévia e é gravada na aplicação', () => {
  const db = dbFixos();
  const {candidates:c} = preparar(db, [tx({plId:'sal', description:'SALARIO EMPRESA', amount:9900, date:'2026-11-20'})]);
  const anc = core.sugerirAncorasCiclo(db.cfg, db.fixos, c.filter(x => x.target === 'lancs'));
  eq(anc.map(a => [a.mk, a.data]), [['2026-12', '2026-11-20']]);
  core.montarFixosSup(db, c, anc, []);
  eq(c[0]._mk, '2026-12', 'com a âncora, 20/11 já é Dezembro');
  anc[0].checked = false;
  core.montarFixosSup(db, c, anc, []);
  eq(c[0]._mk, '2026-11', 'sem a âncora volta a Novembro');
  anc[0].checked = true;
  const sup = core.montarFixosSup(db, c, anc, []);
  const r = core.aplicarTriagem(db, c, sup, anc, '2026-11-26');
  eq(r.ancoras, ['2026-12=2026-11-20']);
  eq(db.cfg.iniCiclo, {'2026-12':'2026-11-20'});
});

test('inv 2: aplicar triagem com cartão regera a fatura', () => {
  const db = novoDb();
  const r = preparar(db, [card({plId:'d', description:'IFOOD', amount:64.9, date:'2026-11-03'})]);
  core.aplicarTriagem(db, r.candidates, [], [], '2026-11-26');
  eq(db.lancs.filter(l => l.sub === 'fat').map(l => [l.val, l.ccMk]), [[64.9, '2026-11']]);
});

// ── categorias e comandos ──
test('renomear categoria reescreve tudo (e as regras aprendidas); duplicada é recusada', () => {
  const db = novoDb({
    lancs:[{id:1, tipo:'e', sub:'imp', cat:'Lazer', desc:'a', val:1, data:'2026-11-01'}, {id:2, tipo:'e', sub:'fat', cat:'Cartão de Crédito'}],
    ccLancs:[{id:3, ccId:7, cat:'Lazer', titular:'eu', desc:'b', val:2, data:'2026-11-01'}],
    fixos:[{id:4, gid:1, tipo:'e', cat:'Lazer', val:10, ini:'2026-01', fim:null}],
    ocorrs:[{gid:1, mk:'2026-11', tipo:'e', cat:'Lazer', val:9}], syncRegrasCat:{'e|cinema':'Lazer', 'r|cinema':'Lazer'},
  });
  eq(core.contarCatUso(db, 'e', 'Lazer'), 4);
  eq(core.renomearCategoria(db, {tipo:'e', de:'Lazer', para:'Moradia'}).erro, 'duplicada');
  const r = core.renomearCategoria(db, {tipo:'e', de:'Lazer', para:'Diversão'});
  eq(r.log, ['cat_rename', {tipo:'e', de:'Lazer', para:'Diversão'}]);
  eq([db.lancs[0].cat, db.ccLancs[0].cat, db.fixos[0].cat, db.ocorrs[0].cat], ['Diversão', 'Diversão', 'Diversão', 'Diversão']);
  eq(db.syncRegrasCat, {'e|cinema':'Diversão', 'r|cinema':'Lazer'});
  assert.ok(db.catsE.includes('Diversão') && !db.catsE.includes('Lazer'));
});

test('excluir categoria em uso exige destino válido e move tudo', () => {
  const db = novoDb({lancs:[{id:1, tipo:'e', sub:'imp', cat:'Lazer', desc:'a', val:1, data:'2026-11-01'}]});
  eq(core.excluirCategoria(db, {tipo:'e', cat:'Lazer'}).erro, 'destino_obrigatorio');
  eq(core.excluirCategoria(db, {tipo:'e', cat:'Lazer', para:'Inexistente'}).erro, 'destino_invalido');
  const r = core.excluirCategoria(db, {tipo:'e', cat:'Lazer', para:'Outros'});
  eq([r.ok, r.afetados, db.lancs[0].cat, db.catsE.includes('Lazer')], [true, 1, 'Outros', false]);
  eq(core.excluirCategoria(db, {tipo:'e', cat:'Internet'}).afetados, 0, 'sem uso: exclui sem destino');
});

test('recategorizar: parcela muda a série inteira; cartão regera a fatura; fatura é recusada', () => {
  const db = novoDb({
    lancs:[1, 2].map(n => ({id:n, sub:'pa', pid:9, tipo:'e', cat:'Outros', desc:'Sofá', val:100, data:'2026-1'+n+'-05'})),
    ccLancs:[{id:5, ccId:7, cat:'Outros', titular:'eu', desc:'b', val:2, data:'2026-11-01'}],
  });
  core.recategorizar(db, {origem:'lanc', id:1, cat:'Moradia'});
  eq(db.lancs.filter(l => l.sub === 'pa').map(l => l.cat), ['Moradia', 'Moradia']);
  core.recategorizar(db, {origem:'cc', id:5, cat:'Lazer'});
  const fat = db.lancs.find(l => l.sub === 'fat');
  assert.ok(fat, 'syncFaturas rodou');
  eq(core.recategorizar(db, {origem:'lanc', id:fat.id, cat:'Lazer'}).erro, 'fatura');
  eq(core.recategorizar(db, {origem:'lanc', id:999, cat:'Lazer'}).erro, 'nao_encontrado');
});

// ── migrações ──
test('inv 12: migrar roda cada reparo uma vez (flags) e carimba o schemaVersion', () => {
  const db = novoDb({ccLancs:[
    {id:1, ccId:7, desc:'LOJA I1/3', val:50, data:'2026-10-04', titular:'eu', cat:'Outros'},
    {id:2, ccId:7, desc:'Mercado*X', val:9, data:'2026-10-05', titular:'eu'},
    {id:3, ccId:7, desc:'MERCADO*X', val:9, data:'2026-10-05', titular:'eu'}]});
  const m = core.migrar(db);
  eq(db.schemaVersion, core.SCHEMA_VERSION);
  eq(m.resultados.migParcCSV, {grupos:1, criados:2});
  eq(m.resultados.migDedupCase, {removidos:1});
  eq(m.logs.map(l => l[0]), ['reproc_parc_csv', 'dedup_cc_case']);
  assert.ok(db.migParcCSV && db.migReconcParc2 && db.migDedupCase && db.migCicloUtil1 && db.migFixoVinc1);
  const antes = JSON.stringify(db);
  const m2 = core.migrar(db);
  eq(m2.resultados, {});
  eq(JSON.stringify(db), antes, 'segunda vez não muda nada');
});

test('inv 10: reconciliar parcela avulsa absorve o débito (uma linha só, parcela paga)', () => {
  const db = novoDb({lancs:[
    {id:1, sub:'pa', tipo:'e', desc:'Curso (1/2)', val:500, data:'2026-10-10', cat:'Educação', pid:1, pn:1, pt:2},
    {id:2, sub:'pa', tipo:'e', desc:'Curso (2/2)', val:500, data:'2026-11-10', cat:'Educação', pid:1, pn:2, pt:2},
    {id:3, sub:'imp', tipo:'e', desc:'PAGTO CURSO', val:500, data:'2026-11-12', cat:'Outros'}]});
  const r = core.reconciliarParcelasExistentes(db);
  eq(r, {reconc:1, recriadas:0});
  eq(db.lancs.map(l => [l.id, !!l.pago]), [[1, false], [2, true]]);
  eq(db.lancs[1].obs, 'PAGTO CURSO');
});

// ── lista "a classificar" ──
test('pendentes: linhas novas sem o que já existe; remontagem igual à sync direta', () => {
  const db = novoDb({lancs:[{id:1, sub:'imp', tipo:'e', desc:'X', val:10, data:'2026-11-01', plId:'ja'}]});
  const data = {accounts:[{id:'acc-cc', type:'BANK', banco:'Itaú', plItemId:'item-1'}, {id:'acc-card', type:'CREDIT', banco:'Itaú', plItemId:'item-1'}],
    transactions:[tx({plId:'ja', description:'X', amount:-10, date:'2026-11-01'}),
                  tx({plId:'a', description:'Mercado', amount:-80, date:'2026-11-06'}),
                  tx({plId:'a', description:'Mercado', amount:-80, date:'2026-11-06'}),
                  card({plId:'t1', description:'LOJA TV 1/3', amount:300, date:'2026-11-04', installment:{n:1, total:3}}),
                  card({plId:'t2', description:'LOJA TV 2/3', amount:300, date:'2026-12-04', installment:{n:2, total:3}})]};
  const ix = core.indicesSync(db);
  const linhas = core.linhasPendentes(data, ix.existing);
  eq(linhas.map(r => [r.pl_id, r.item_id, r.conta.banco]), [['a', 'item-1', 'Itaú'], ['t1', 'item-1', 'Itaú'], ['t2', 'item-1', 'Itaú']]);
  const direto = core.buildSyncCandidates(db, data, ix.existing, ix.existDV).candidates;
  const remontado = core.buildSyncCandidates(db, core.dadosDePendentes(linhas), ix.existing, ix.existDV).candidates;
  eq(remontado.map(c => [c.desc, c.val, c.target]), direto.map(c => [c.desc, c.val, c.target]).filter((x, i, a) => i === a.findIndex(y => y[0] === x[0])));
  eq(core.idsDoCandidato(remontado.find(c => c.installmentGroup)), ['t1', 't2']);
  db.pluggyIgnored = {a:{}};
  eq(core.pendentesJaResolvidos(linhas, core.indicesSync(db).existing), ['a']);
});

// ── o que sincronizar (app e sync agendada) ──
test('janelaSync: última sync − recuo (padrão 10, limitado a 0–90); 90 dias na primeira vez', () => {
  eq(core.janelaSync(novoDb({pluggyLastSync:'2026-11-20'}), '2026-11-26'), '2026-11-10');
  eq(core.janelaSync(novoDb({pluggyLastSync:'2026-11-20', pluggyBufferDias:0}), '2026-11-26'), '2026-11-20');
  eq(core.janelaSync(novoDb({pluggyLastSync:'2026-11-20', pluggyBufferDias:500}), '2026-11-26'), '2026-08-22');
  eq(core.janelaSync(novoDb(), '2026-11-26'), '2026-08-28');
});

test('contasImportaveis e prepararContas', () => {
  const db = novoDb({pluggyItemNames:{'item-1':'Meu Itaú'}, pluggyAccs:{
    a:{tipo:'BANK', incluir:true, configurado:true, nome:'Itaú PF'}, b:{tipo:'BANK', incluir:false, configurado:true},
    c:{tipo:'CREDIT', ccId:7, configurado:true}, d:{tipo:'CREDIT', ccId:'ignore', configurado:true}, e:{tipo:'BANK', incluir:true}}});
  eq(core.contasImportaveis(db), ['a', 'c']);
  const accs = core.prepararContas(db, 'item-1', {connector:'Itaú'}, [{id:'a', type:'BANK'}, {id:'c', type:'CREDIT'}]);
  eq(accs.map(x => [x.banco, x.plItemId]), [['Itaú PF', 'item-1'], ['Meu Itaú', 'item-1']]);
});

// ── resolver um pendente (API / Smith) ──
function triagemUm(db, transactions){
  const {candidates} = preparar(db, transactions);
  const fixosSup = core.montarFixosSup(db, candidates, [], []);
  return {cands:candidates, fixosSup};
}
const FIXO_NET = {id:1, gid:1, desc:'Internet', val:100, dia:15, cat:'Internet', tipo:'e', ini:'2026-01', fim:null};

test('resolverPendente: importa com fixo escolhido, baixa no ciclo, registra autoria e não mexe na marca', () => {
  const db = novoDb({fixos:[FIXO_NET], pluggyLastSync:'2026-11-20'});
  const t = triagemUm(db, [tx({plId:'a', description:'PIX VIVO', amount:-99.9, date:'2026-11-15'}),
                           tx({plId:'b', description:'Padaria', amount:-12.5, date:'2026-11-16'})]);
  const r = core.resolverPendente(db, Object.assign({id:'a', acao:'importar', fixo:{gid:1, mk:'2026-11'}, hoje:'2026-11-26', agora:'2026-11-26T15:00:00Z', autor:'smith'}, t));
  assert.ok(r.ok, r.mensagem);
  eq([r.resolucao, r.ids, r.fixo, r.categoria], ['importado', ['a'], {gid:1, mk:'2026-11', descricao:'Internet'}, 'Internet']);
  const l = db.lancs.find(x => x.plId === 'a');
  eq([l.subGid, l.autor, l.cat, l.val], [1, 'smith', 'Internet', 99.9]);
  eq(db.ocorrs.map(o => [o.gid, o.mk, o.deleted, o.subVal]), [[1, '2026-11', true, 99.9]]);
  assert.ok(!db.lancs.some(x => x.plId === 'b'), 'só o item pedido');
  eq(db.pluggyLastSync, '2026-11-20');
  eq(db.syncRegrasFixo, {[core.regraKey('PIX VIVO')]: 1}, 'aprende (lembrar padrão)');
  eq(db.ajustesExternos.at(-1), {ts:'2026-11-26T15:00:00Z', autor:'smith', desc:'importou "PIX VIVO" (99,90) → fixo Internet'});
});

test('resolverPendente: ignorar memoriza; cartão com titular família; erros não alteram nada', () => {
  const db = novoDb({fixos:[FIXO_NET]});
  const t = triagemUm(db, [tx({plId:'a', description:'Padaria', amount:-12.5, date:'2026-11-16'}),
                           card({plId:'k', description:'Presente', amount:80, date:'2026-11-03'})]);
  const antes = JSON.stringify(db);
  const args = (o) => Object.assign({hoje:'2026-11-26', agora:'2026-11-26T15:00:00Z', autor:'smith'}, t, o);
  for (const [o, cod] of [[{id:'x', acao:'importar'}, 'nao_encontrado'], [{id:'a', acao:'apagar'}, 'parametro_invalido'],
                          [{id:'a', acao:'importar', cat:'Inexistente'}, 'categoria_invalida'],
                          [{id:'a', acao:'importar', titular:'fam'}, 'parametro_invalido'],
                          [{id:'k', acao:'importar', fixo:{gid:1, mk:'2026-11'}}, 'parametro_invalido'],
                          [{id:'a', acao:'importar', fixo:{gid:1, mk:'2026-10'}}, 'fixo_invalido']]) {
    eq(core.resolverPendente(db, args(o)).erro, cod);
  }
  eq(JSON.stringify(db), antes, 'erro não altera o db');
  assert.ok(core.resolverPendente(db, args({id:'a', acao:'ignorar'})).ok);
  eq(db.pluggyIgnored.a.desc, 'Padaria');
  assert.ok(!db.lancs.some(x => x.plId === 'a'));
  const r = core.resolverPendente(db, args({id:'k', acao:'importar', titular:'fam', cat:'Lazer'}));
  eq(r.criados.map(c => c.origem), ['cartao']);
  assert.ok(!db.lancs.some(l => l.sub === 'fat' && l.autor), 'linha de fatura não leva autoria');
  const k = db.ccLancs.find(x => x.plId === 'k');
  eq([k.titular, k.cat, k.autor], ['fam', 'Lazer', 'smith']);
  eq(db.lancs.filter(l => l.sub === 'fat').length, 0, 'syncFaturas rodou e família não vira despesa (inv 2, inv 8)');
});

test('resolverPendente: fixo já baixado no ciclo é recusado', () => {
  const db = novoDb({fixos:[FIXO_NET], ocorrs:[{id:1, gid:1, mk:'2026-11', deleted:true, sub:true, subVal:100}]});
  const t = triagemUm(db, [tx({plId:'a', description:'PIX VIVO', amount:-100, date:'2026-11-15'})]);
  eq(core.resolverPendente(db, Object.assign({id:'a', acao:'importar', fixo:{gid:1, mk:'2026-11'}, hoje:'2026-11-26'}, t)).erro, 'fixo_ja_pago');
});

// ── categorias removidas (inv 20) ──
test('inv 20: catValida nunca devolve categoria que não existe na conta', () => {
  const db = novoDb({catsE:['Supermercado','Combustível','Casa - Custos','Outros','Bike'], catsR:['Salário','Investimento']});
  eq(core.catValida(db, 'e', 'Bike'), 'Bike');
  eq(core.catValida(db, 'e', 'Alimentação'), 'Supermercado');
  eq(core.catValida(db, 'e', 'Transporte'), 'Combustível');
  eq(core.catValida(db, 'e', 'Moradia'), 'Casa - Custos');
  eq(core.catValida(db, 'e', 'Vestuário'), 'Outros');
  eq(core.catValida(db, 'r', 'Investimentos'), 'Investimento');
  eq(core.catValida(novoDb({catsE:['Carro','Bike']}), 'e', 'Saúde'), 'Bike', 'sem Outros: a última da lista');
});

test('inv 20: candidato da Pluggy e triagem só usam categorias existentes', () => {
  const db = novoDb({catsE:['Supermercado','Combustível','Outros']});
  const r = preparar(db, [
    tx({plId:'a', date:'2026-11-28', amount:-298.93, description:'SUPERMERCADO SAO ROQUE', category:'Groceries'}),
    card({plId:'b', date:'2026-11-27', amount:150, description:'SEM PARAR ABASTECE', category:'Gas stations'}),
    card({plId:'c', date:'2026-11-26', amount:67.08, description:'MERCADOLIVRE', category:'Housing'}),
  ]);
  eq(r.candidates.map(c => c.cat), ['Supermercado', 'Combustível', 'Outros']);
  // pendente montado antes da categoria ser removida: a triagem corrige na hora de gravar
  r.candidates[0].cat = 'Alimentação';
  core.aplicarTriagem(db, r.candidates, [], [], '2026-11-30');
  eq(db.lancs.filter(l => l.sub !== 'fat').map(l => l.cat).concat(db.ccLancs.map(l => l.cat)), ['Supermercado', 'Combustível', 'Outros']);
});

test('recategorizar recusa categoria inexistente; definirTitular muda a série e refaz a fatura', () => {
  const db = novoDb({ccLancs:[
    {id:1, ccId:7, desc:'Bike 1/3', val:100, data:'2026-11-01', cat:'Lazer', titular:'eu', sub:'pa', pid:'p1', pn:1, pt:3},
    {id:2, ccId:7, desc:'Bike 2/3', val:100, data:'2026-12-01', cat:'Lazer', titular:'eu', sub:'pa', pid:'p1', pn:2, pt:3},
    {id:3, ccId:7, desc:'Uber', val:30, data:'2026-11-02', cat:'Lazer', titular:'eu', sub:'av'},
  ]});
  eq(core.recategorizar(db, {origem:'cc', id:3, cat:'Transporte'}).erro, 'cat_inexistente');
  eq(core.recategorizar(db, {origem:'cc', id:3, cat:'Alimentação'}).ok, true);
  const r = core.definirTitular(db, {id:1, titular:'fam'});
  eq([r.ok, r.serie], [true, true]);
  eq(db.ccLancs.map(l => l.titular), ['fam', 'fam', 'eu']);
  eq(core.definirTitular(db, {id:3, titular:'x'}).erro, 'parametro_invalido');
  eq(db.lancs.filter(l => l.sub === 'fat').reduce((s, l) => s + l.val, 0), 30, 'inv 2/8: fatura refeita só com o gasto "eu"');
});
