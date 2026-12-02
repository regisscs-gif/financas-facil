// Testes do core/ (etapa 1): datas, ciclo, fixos, cartões, parcelas e resumos.
// Rodam em Node puro (node --test tests/core/), em dois fusos (America/Sao_Paulo e UTC — o
// servidor das Edge Functions roda em UTC), via tests/run.py. Cada invariante do CLAUDE.md
// coberto aqui está marcado com "inv N".
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../core/index.js';

const CUSTOM25 = {modelo:'custom', diaInicio:25};
const eq = assert.deepEqual;

function novoDb(over){
  return Object.assign({lancs:[], fixos:[], ocorrs:[], cartoes:[], ccLancs:[], cofrinhos:[], cofrinhoMovs:[],
    cfg:{modelo:'cal', diaInicio:1}, nid:100}, over||{});
}

// ── datas ──
test('inv 5: avanca recebe mês 1-based; mesKey recebe 0-based', () => {
  eq(core.avanca(2026, 1, 31, 1), '2026-03-03');       // 31/jan + 1 mês → estoura fevereiro
  eq(core.avanca(2026, 12, 10, 1), '2027-01-10');
  eq(core.mesKey(0, 2026), '2026-01');
  eq(core.mesKey(11, 2026), '2026-12');
});

test('feriados nacionais e dia útil', () => {
  const f = core.feriadosBR(2026);
  assert.ok(f['2026-04-03'], 'Sexta-feira Santa 2026');
  assert.ok(f['2026-02-16'] && f['2026-02-17'], 'Carnaval 2026');
  assert.ok(f['2026-06-04'], 'Corpus Christi 2026');
  assert.ok(f['2026-11-20'], 'Consciência Negra (desde 2024)');
  assert.ok(!core.feriadosBR(2023)['2023-11-20']);
  assert.equal(core.ehDiaUtil('2026-10-25'), false, 'domingo');
  assert.equal(core.ehDiaUtil('2026-10-23'), true, 'sexta');
});

test('hojeEm usa o fuso pedido, não o do servidor', () => {
  const agora = new Date('2026-11-27T01:30:00Z');       // 22:30 de 26/11 em São Paulo
  eq(core.hojeEm('America/Sao_Paulo', agora), '2026-11-26');
  eq(core.hojeEm('UTC', agora), '2026-11-27');
});

// ── ciclo ──
test('ciclo calendário: 1º ao último dia', () => {
  eq(core.getCicloStr({modelo:'cal', diaInicio:1}, 1, 2028), {ini:'2028-02-01', fim:'2028-02-29'});
  eq(core.getCicloStr(undefined, 11, 2026), {ini:'2026-12-01', fim:'2026-12-31'});
});

test('inv 18: dia de corte recua para o dia útil anterior; fim = véspera do próximo início', () => {
  // 25/10/2026 é domingo → ciclo de Novembro começa sexta 23/10; Outubro termina 22/10.
  eq(core.getCicloStr(CUSTOM25, 10, 2026), {ini:'2026-10-23', fim:'2026-11-24'});
  eq(core.getCicloStr(CUSTOM25, 9, 2026).fim, '2026-10-22');
  // anteciparUtil:false volta ao dia fixo
  eq(core.getCicloStr({...CUSTOM25, anteciparUtil:false}, 10, 2026).ini, '2026-10-25');
  // sem buracos nem sobreposição ao longo de 3 anos
  for (let i = 0; i < 36; i++) {
    const a = core.getCicloStr(CUSTOM25, i, 2025), b = core.getCicloStr(CUSTOM25, i + 1, 2025);
    eq(core.addDiasStr(a.fim, 1), b.ini, 'ciclo ' + i);
  }
});

test('inv 18: âncora gravada e âncora provisória (cfgComAncoras) movem início e fim vizinho', () => {
  const cfg = {...CUSTOM25, iniCiclo:{'2026-12':'2026-11-20'}};
  eq(core.getCicloStr(cfg, 11, 2026).ini, '2026-11-20');
  eq(core.getCicloStr(cfg, 10, 2026).fim, '2026-11-19');
  const tmp = core.cfgComAncoras(cfg, {'2026-12':'2026-11-27'});
  eq(core.getCicloStr(tmp, 11, 2026).ini, '2026-11-27');
  eq(cfg.iniCiclo['2026-12'], '2026-11-20', 'cfg original intacto');
});

test('inv 1: pertenceCiclo compara strings e inclui o último dia', () => {
  assert.ok(core.pertenceCiclo(CUSTOM25, '2026-11-24', 10, 2026));
  assert.ok(!core.pertenceCiclo(CUSTOM25, '2026-11-25', 10, 2026));
  assert.ok(core.pertenceCiclo(CUSTOM25, '2026-10-23', 10, 2026));
  assert.ok(core.pertenceCiclo({modelo:'cal'}, '2026-11-30', 10, 2026));
});

test('inv 16: cicloMesKey devolve o mês do CICLO, não o do calendário', () => {
  eq(core.cicloMesKey(CUSTOM25, '2026-09-25'), '2026-10');
  eq(core.cicloMesKey(CUSTOM25, '2026-10-23'), '2026-11');   // dia útil antecipado
  eq(core.cicloMesKey(CUSTOM25, '2026-10-22'), '2026-10');
  eq(core.cicloMesKey(CUSTOM25, '2026-12-28'), '2027-01');   // virada de ano
  eq(core.cicloMesKey({modelo:'cal'}, '2026-09-25'), '2026-09');
});

test('sugerirAncorasCiclo: salário dentro da janela e 80–125% do fixo de receita', () => {
  const fixos = [{gid:1, tipo:'r', val:10000, ini:'2026-01', fim:null}];
  const s = core.sugerirAncorasCiclo(CUSTOM25, fixos, [
    {data:'2026-11-20', val:9900, tipo:'r', desc:'SALARIO'},
    {data:'2026-11-21', val:300, tipo:'r', desc:'PIX'},           // valor baixo
  ]);
  eq(s.map(a => [a.mk, a.data]), [['2026-12', '2026-11-20']]);
  eq(core.sugerirAncorasCiclo({modelo:'cal'}, fixos, [{data:'2026-11-20', val:9900, tipo:'r'}]), []);
});

// ── fixos ──
test('fixosVigentes: versão mais nova por gid + ocorrência do mês (edição e supressão)', () => {
  const db = novoDb({
    fixos:[{id:1, gid:1, desc:'Aluguel', val:2000, dia:10, cat:'Moradia', tipo:'e', ini:'2026-01', fim:'2026-06'},
           {id:2, gid:1, desc:'Aluguel', val:2200, dia:10, cat:'Moradia', tipo:'e', ini:'2026-06', fim:null},
           {id:3, gid:2, desc:'Net', val:100, dia:15, cat:'Internet', tipo:'e', ini:'2026-01', fim:null}],
    ocorrs:[{gid:2, mk:'2026-07', deleted:true}, {gid:1, mk:'2026-08', desc:'Aluguel', val:2500, dia:10, cat:'Moradia', tipo:'e'}],
  });
  eq(core.fixosVigentes(db, 4, 2026).map(f => f.val).sort(), [100, 2000]);
  eq(core.fixosVigentes(db, 6, 2026).map(f => [f.gid, f.val]), [[1, 2200]]);
  eq(core.fixosVigentes(db, 7, 2026).find(f => f.gid === 1), {gid:1, desc:'Aluguel', val:2500, dia:10, cat:'Moradia', tipo:'e', override:true});
});

// ── cartões ──
function dbCartao(){
  return novoDb({
    cartoes:[{id:7, nome:'Nubank', fecha:10, vence:17}],
    ccLancs:[{id:1, ccId:7, data:'2026-10-15', desc:'Mercado', val:200, titular:'eu', cat:'Mercado'},
             {id:2, ccId:7, data:'2026-11-10', desc:'Farmácia', val:50, titular:'eu', cat:'Saúde'},
             {id:3, ccId:7, data:'2026-11-05', desc:'Presente mãe', val:300, titular:'fam', cat:'Presentes'},
             {id:4, ccId:7, data:'2026-11-11', desc:'Livro', val:40, titular:'eu', cat:'Educação'}],
  });
}

test('periodoFatura / gastosCC: janela do dia após o fechamento até o fechamento', () => {
  const db = dbCartao();
  eq(core.gastosCC(db, 7, 10, 2026).map(l => l.id), [1, 2, 3]);   // 11/10 a 10/11
  eq(core.gastosCC(db, 7, 11, 2026).map(l => l.id), [4]);
  eq(core.gastosCC(db, 99, 10, 2026), []);
});

test('inv 8: totalFaturaEu e a fatura do app ignoram titular fam', () => {
  const db = dbCartao();
  eq(core.totalFaturaEu(db, 7, 10, 2026), 250);
});

test('inv 2: syncFaturas recria os sub=fat a cada mudança, no vencimento, só a parte eu', () => {
  const db = dbCartao();
  core.syncFaturas(db);
  eq(db.lancs.map(l => [l.desc, l.val, l.data, l.ccMk]),
     [['Fatura Nubank Nov/2026', 250, '2026-12-17', '2026-11'], ['Fatura Nubank Dez/2026', 40, '2027-01-17', '2026-12']]);
  db.ccLancs = db.ccLancs.filter(l => l.id !== 4);                  // apagou a compra → some a fatura
  core.syncFaturas(db);
  eq(db.lancs.map(l => l.desc), ['Fatura Nubank Nov/2026']);
  db.ccLancs.push({id:5, ccId:7, data:'2026-11-08', desc:'Atrasada', val:10, titular:'eu', fatMk:'2026-12'});
  core.syncFaturas(db);                                             // fatMk força a fatura de Dezembro
  eq(db.lancs.map(l => [l.ccMk, l.val]), [['2026-11', 250], ['2026-12', 10]]);
  assert.ok(db.lancs.every(l => l.id >= 100), 'ids novos vêm de db.nid');
});

// ── parcelas ──
test('ccParcKey: mesma parcela com datas diferentes tem a mesma identidade; formato antigo também', () => {
  const a = core.ccParcKey({ccId:7, sub:'pa', desc:'Loja TV', val:300, pn:2, pt:3, data:'2026-12-04'});
  const b = core.ccParcKey({ccId:7, sub:'pa', desc:'LOJA  TV', val:300.001, pn:2, pt:3, data:'2026-12-09'});
  const c = core.ccParcKey({ccId:7, desc:'Loja TV I2/3', val:300});
  assert.equal(a, b); assert.equal(a, c);
  assert.equal(core.ccParcKey({ccId:7, desc:'Mercado', val:10}), null);
});

test('parcelaFatura prevê as parcelas futuras e marca as que já existem', () => {
  const ex = {[core.ccParcKeyParts(7, 'LOJA TV', 300, 2, 3)]: true};
  const p = core.parcelaFatura('LOJA TV I1/3', '2026-11-04', 300, ex, 7);
  eq(p.futureDates.map(f => [f.data, f.pn, f.dup]), [['2026-12-04', 2, true], ['2027-01-04', 3, false]]);
});

test('matchParcelaPendente: casa por valor + mês, descrição só ranqueia', () => {
  const db = novoDb({lancs:[
    {id:1, sub:'pa', tipo:'e', desc:'Passeio Caminho da Fé (2/4)', val:500, data:'2026-11-10', cat:'Lazer', pid:1, pn:2, pt:4},
    {id:2, sub:'pa', tipo:'e', desc:'Curso (1/2)', val:500, data:'2026-11-12', cat:'Educação', pid:2, pn:1, pt:2},
    {id:3, sub:'pa', tipo:'e', desc:'Paga (1/2)', val:500, data:'2026-11-12', cat:'Lazer', pid:3, pn:1, pt:2, pago:true},
  ]});
  eq(core.matchParcelaPendente(db, 'PIX TRANSF FOCA', 505, '2026-11-15', null, 'Lazer').id, 1);
  eq(core.matchParcelaPendente(db, 'PAGTO CURSO', 500, '2026-11-15', null, null).id, 2);
  eq(core.matchParcelaPendente(db, 'PIX', 500, '2026-11-15', {1:true, 2:true}, null), null, 'pago não casa de novo');
  eq(core.matchParcelaPendente(db, 'PIX', 560, '2026-11-15', null, null), null, 'valor fora da tolerância');
  eq(core.matchParcelaPendente(db, 'PIX', 500, '2027-01-15', null, null), null, 'mês distante');
});

test('seriesParcelas: pagas = reconciliadas ou já vencidas', () => {
  const db = novoDb({lancs:[1, 2, 3].map(n => ({id:n, sub:'pa', tipo:'e', desc:'Sofá ('+n+'/3)', val:100, pid:9, pn:n, pt:3,
    data:'2026-1'+(n - 1)+'-05', pago:n === 2}))});
  const [s] = core.seriesParcelas(db, '2026-10-20');
  eq([s.desc, s.pagas, s.restantes, s.total, s.termina], ['Sofá', 2, 1, 300, '2026-12-05']);
});

// ── resumos ──
function dbResumo(){
  return novoDb({
    cfg:{...CUSTOM25},
    fixos:[{id:1, gid:1, desc:'Salário', val:10000, dia:25, cat:'Salário', tipo:'r', ini:'2026-01', fim:null},
           {id:2, gid:2, desc:'Aluguel', val:2000, dia:10, cat:'Moradia', tipo:'e', ini:'2026-01', fim:null},
           {id:3, gid:3, desc:'Claro', val:100, dia:15, cat:'Internet', tipo:'e', ini:'2026-01', fim:null}],
    lancs:[{id:10, sub:'imp', tipo:'e', desc:'PIX IMOBILIARIA', val:2050, data:'2026-11-10', cat:'Moradia'},
           {id:11, sub:'imp', tipo:'e', desc:'PADARIA', val:30, data:'2026-11-12', cat:'Alimentação'},
           {id:12, sub:'pa', tipo:'e', desc:'Sofá (1/3)', val:400, data:'2026-11-05', cat:'Casa', pid:1, pn:1, pt:3},
           {id:13, sub:'fat', tipo:'e', desc:'Fatura Nubank Out/2026', val:900, data:'2026-11-17', cat:'Cartão de Crédito'},
           {id:14, sub:'imp', tipo:'e', desc:'FORA DO CICLO', val:999, data:'2026-11-25', cat:'Outros'}],
  });
}

test('lancsDoMes / somaR / somaE respeitam o ciclo custom', () => {
  const db = dbResumo();
  eq(core.lancsDoMes(db, 10, 2026).map(l => l.id), [10, 11, 12, 13]);
  eq(core.somaR(db, 10, 2026), 10000);
  eq(core.somaE(db, 10, 2026), 2050 + 30 + 400 + 900 + 2000 + 100);
});

test('comprometimento: realizado quando existe, senão planejado; sem dupla contagem', () => {
  const c = core.comprometimento(dbResumo(), 10, 2026);
  eq([c.rec, c.fixE, c.parcE, c.varE, c.ccE], [10000, 2050 + 100, 400, 30, 900]);
  eq(c.livre, 10000 - 2150 - 400 - 30 - 900);
  eq(c.fixos, [{gid:2, planejado:2000, val:2050, lancId:10}, {gid:3, planejado:100, val:100, lancId:null}]);
});

test('inv 8: evoRegistros junta conta (sem fat) e cartão só eu', () => {
  const db = dbResumo();
  db.ccLancs = [{id:1, ccId:7, data:'2026-11-01', desc:'iFood', val:60, titular:'eu', cat:'Delivery'},
                {id:2, ccId:7, data:'2026-11-01', desc:'Filho', val:80, titular:'fam', cat:'Lazer'}];
  const r = core.evoRegistros(db, 10, 2026, 'e');
  eq(r.map(x => [x.desc, x.origem]), [['PIX IMOBILIARIA', 'lanc'], ['PADARIA', 'lanc'], ['Sofá (1/3)', 'lanc'], ['iFood', 'cc']]);
  eq(core.evoRegistros(db, 10, 2026, 'r'), []);
});

test('cofSaldo é sempre a soma das movimentações', () => {
  const db = novoDb({cofrinhoMovs:[{cofId:1, val:100}, {cofId:1, val:-30}, {cofId:2, val:5}]});
  eq(core.cofSaldo(db, 1), 70);
  eq(core.cofSaldo(db, 3), 0);
});

test('vencimentoFixo: o dia do fixo dentro da janela do ciclo (API /fixos)', () => {
  const cal = {modelo:'cal', diaInicio:1};
  eq(core.vencimentoFixo(cal, '2026-11', 10), '2026-11-10');
  eq(core.vencimentoFixo(cal, '2026-02', 31), '2026-02-28');              // dia maior que o mês = último dia
  // ciclo 2026-11 = 23/10–24/11: dia 28 vence 28/10 (não 28/11, que já é do ciclo 2026-12)
  eq(core.vencimentoFixo(CUSTOM25, '2026-11', 28), '2026-10-28');
  eq(core.vencimentoFixo(CUSTOM25, '2026-11', 10), '2026-11-10');
  eq(core.vencimentoFixo(CUSTOM25, '2026-11', 23), '2026-11-23');        // 23/10 e 23/11 na janela: o do mês do ciclo
  eq(core.vencimentoFixo(CUSTOM25, '2026-01', 30), '2025-12-30');        // vira o ano
  // âncora que adia o início para 28/10: dias 25–27 ficam fora → o limite mais próximo
  const anc = {...CUSTOM25, iniCiclo:{'2026-11':'2026-10-28'}};
  eq(core.vencimentoFixo(anc, '2026-11', 26), '2026-10-28');
  for (const [mk, dia] of [['2026-11', 28], ['2026-03', 31], ['2026-01', 2]]) {
    const v = core.vencimentoFixo(CUSTOM25, mk, dia);
    eq(core.cicloMesKey(CUSTOM25, v), mk, `${mk} dia ${dia} → ${v} pertence ao ciclo`);
  }
});
