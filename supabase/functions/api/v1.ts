// Contrato v1 do balcão (API.md). Cada rota transforma o resultado do core/ no formato público:
// valores em CENTAVOS (inteiro), datas 'YYYY-MM-DD', ciclo 'YYYY-MM'. O core/ pode mudar à
// vontade; este arquivo garante que a v1 continua respondendo igual. Mudança incompatível = v2.
//
// Nunca devolve credenciais, ids de conexão/conta da Pluggy nem tokens.

import * as coreJs from "../_shared/core/index.js";
// deno-lint-ignore no-explicit-any
const core: any = coreJs;

export class ErroApi extends Error {
  constructor(public status: number, public codigo: string, mensagem: string) { super(mensagem); }
}

export interface Contexto {
  db: any;                       // pacotão já migrado (em memória; leituras nunca gravam)
  hoje: string;                  // YYYY-MM-DD em America/Sao_Paulo
  params: URLSearchParams;
  bancoEstado: () => Promise<any | null>;
  pendentes: () => Promise<any[]>;
}

export const centavos = (v: number | null | undefined) => v == null ? null : Math.round(v * 100);

function mkAtual(ctx: Contexto): string { return core.cicloMesKey(ctx.db.cfg, ctx.hoje); }
function lerMk(ctx: Contexto, mk: string): { mk: string; m: number; y: number } {
  if (mk === "atual") mk = mkAtual(ctx);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mk)) throw new ErroApi(422, "parametro_invalido", "Ciclo deve ser 'YYYY-MM' ou 'atual'");
  return { mk, m: +mk.slice(5, 7) - 1, y: +mk.slice(0, 4) };
}
function lerData(ctx: Contexto, nome: string): string | null {
  const v = ctx.params.get(nome);
  if (v == null || v === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ErroApi(422, "parametro_invalido", `'${nome}' deve ser YYYY-MM-DD`);
  return v;
}
function lerLimite(ctx: Contexto, padrao: number, max: number): number {
  const v = ctx.params.get("limite");
  if (v == null || v === "") return padrao;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ErroApi(422, "parametro_invalido", `'limite' deve ser inteiro entre 1 e ${max}`);
  return n;
}
function lerCursor(ctx: Contexto): number {
  const v = ctx.params.get("cursor");
  if (!v) return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new ErroApi(422, "parametro_invalido", "'cursor' inválido");
  return n;
}
function rotuloMk(mk: string): string { return core.MESES[+mk.slice(5, 7) - 1] + "/" + mk.slice(0, 4); }
const nomeCartao = (db: any, id: number) => (db.cartoes.find((c: any) => c.id === id) || {}).nome ?? null;
const nomeConta = (db: any, id: number) => ((db.contas || []).find((c: any) => c.id === id) || {}).nome ?? null;
const titularPub = (t: string) => t === "fam" ? "familia" : "eu";

// ── rotas ──

export async function status(ctx: Contexto, versaoApp: string | null) {
  const be = await ctx.bancoEstado();
  const ex = core.indicesSync(ctx.db).existing;
  const pend = (await ctx.pendentes()).filter((r) => !ex[r.pl_id]).length;
  const conexoes = ((be && be.conexoes) || []).map((c: any) => ({ nome: c.nome, status: c.status, ok: !c.erro, erro: c.erro || null }));
  return {
    api: "v1", app: versaoApp, schemaVersion: ctx.db.schemaVersion ?? null, hoje: ctx.hoje, cicloAtual: mkAtual(ctx),
    ultimaSincronizacao: ctx.db.pluggyLastSync || null,
    sincronizacaoNuvem: (be && be.ultima_execucao && be.ultima_execucao.em) || null,
    conexoes, conexaoComProblema: conexoes.some((c: any) => !c.ok), pendentes: pend,
  };
}

export function ciclo(ctx: Contexto, mkTxt: string) {
  const { mk, m, y } = lerMk(ctx, mkTxt);
  const c = core.getCicloStr(ctx.db.cfg, m, y);
  return { mk, rotulo: rotuloMk(mk), inicio: c.ini, fim: c.fim, atual: mk === mkAtual(ctx) };
}

export function resumo(ctx: Contexto, mkTxt: string) {
  const base = ciclo(ctx, mkTxt), { m, y } = lerMk(ctx, base.mk);
  const cp = core.comprometimento(ctx.db, m, y);
  return {
    ...base,
    receitas: centavos(cp.rec), despesas: centavos(core.somaE(ctx.db, m, y)),
    fixos: centavos(cp.fixE), parcelas: centavos(cp.parcE), variaveis: centavos(cp.varE),
    cartao: centavos(cp.ccE), livre: centavos(cp.livre),
  };
}

export function categoriasDoCiclo(ctx: Contexto, mkTxt: string) {
  const { mk, m, y } = lerMk(ctx, mkTxt);
  const tipo = ctx.params.get("tipo") || "e";
  if (tipo !== "e" && tipo !== "r") throw new ErroApi(422, "parametro_invalido", "'tipo' deve ser 'e' (despesa) ou 'r' (receita)");
  const soma = (mm: number, yy: number) => {
    const o: Record<string, { total: number; n: number }> = {};
    core.evoRegistros(ctx.db, mm, yy, tipo).forEach((r: any) => { const k = r.cat || "Outros"; (o[k] = o[k] || { total: 0, n: 0 }).total += r.val; o[k].n++; });
    return o;
  };
  const atual = soma(m, y), acum: Record<string, number> = {};
  for (let i = 0; i < 12; i++) {
    const d = new Date(y, m - i, 1), s = soma(d.getMonth(), d.getFullYear());
    Object.keys(s).forEach((k) => acum[k] = (acum[k] || 0) + s[k].total);
  }
  const nomes = Array.from(new Set([...Object.keys(atual), ...Object.keys(acum)]));
  return {
    mk, tipo: tipo === "e" ? "despesa" : "receita",
    categorias: nomes.map((k) => ({ categoria: k, emoji: core.emo(k), total: centavos(atual[k]?.total || 0), quantidade: atual[k]?.n || 0, media12: centavos((acum[k] || 0) / 12) }))
      .sort((a: any, b: any) => b.total - a.total || b.media12 - a.media12),
  };
}

export function lancamentos(ctx: Contexto) {
  const db = ctx.db, cAt = core.getCicloStr(db.cfg, +mkAtual(ctx).slice(5, 7) - 1, +mkAtual(ctx).slice(0, 4));
  const de = lerData(ctx, "de") ?? cAt.ini, ate = lerData(ctx, "ate") ?? cAt.fim;
  const cat = ctx.params.get("cat"), origem = ctx.params.get("origem"), busca = core.dkNorm(ctx.params.get("busca") || "");
  if (origem && origem !== "conta" && origem !== "cartao") throw new ErroApi(422, "parametro_invalido", "'origem' deve ser 'conta' ou 'cartao'");
  const limite = lerLimite(ctx, 50, 200), cursor = lerCursor(ctx);
  const itens: any[] = [];
  if (origem !== "cartao") db.lancs.forEach((l: any) => {
    if (l.sub === "fat" || l.data < de || l.data > ate) return;
    itens.push({ id: "c" + l.id, origem: "conta", data: l.data, descricao: l.desc, valor: centavos(l.val), tipo: l.tipo === "r" ? "receita" : "despesa",
      categoria: l.cat, conta: nomeConta(db, l.contaId), parcela: l.sub === "pa" ? { n: l.pn, total: l.pt, paga: !!l.pago } : null,
      fixoGid: l.subGid ?? null, importado: l.sub === "imp" });
  });
  if (origem !== "conta") (db.ccLancs || []).forEach((l: any) => {
    if (l.data < de || l.data > ate) return;
    itens.push({ id: "k" + l.id, origem: "cartao", data: l.data, descricao: l.desc, valor: centavos(l.val), tipo: "despesa",
      categoria: l.cat, cartao: nomeCartao(db, l.ccId), titular: titularPub(l.titular), parcela: l.sub === "pa" ? { n: l.pn, total: l.pt } : null,
      fatura: l.fatMk || null });
  });
  const filtrados = itens.filter((i) => (!cat || i.categoria === cat) && (!busca || core.dkNorm(i.descricao).includes(busca)))
    .sort((a, b) => a.data < b.data ? 1 : a.data > b.data ? -1 : (a.id < b.id ? 1 : -1));
  const pagina = filtrados.slice(cursor, cursor + limite);
  return { de, ate, total: filtrados.length, itens: pagina, proximo: cursor + limite < filtrados.length ? String(cursor + limite) : null };
}

export function fixosDoCiclo(ctx: Contexto, mkTxt: string) {
  const { mk, m, y } = lerMk(ctx, mkTxt), db = ctx.db;
  const vers = core.versoesVigentes(db, mk), cp = core.comprometimento(db, m, y);
  const ult = new Date(y, m + 1, 0).getDate();
  const lancPorId = (id: number) => db.lancs.find((l: any) => l.id === id);
  const pub = (l: any) => l ? { lancamentoId: "c" + l.id, data: l.data, valor: centavos(l.val), descricao: l.desc } : null;
  const fixos = Object.keys(vers).map((g) => {
    const f = vers[g], o = db.ocorrs.find((x: any) => x.gid === f.gid && x.mk === mk);
    const plano = o && !o.deleted ? o : f;
    let situacao = "pendente", pagoCom = null;
    if (o && o.deleted && !o.sub) situacao = "removido_no_mes";
    else if (o && o.deleted && o.sub) {
      situacao = o.subVal === 0 ? "pago_por_fora" : "pago";
      pagoCom = pub(db.lancs.find((l: any) => l.subGid === f.gid && l.data && core.cicloMesKey(db.cfg, l.data) === mk));
    } else {
      const cpf = cp.fixos.find((x: any) => x.gid === f.gid);
      if (cpf && cpf.lancId != null) { situacao = "pago_provavel"; pagoCom = pub(lancPorId(cpf.lancId)); }
    }
    return {
      gid: f.gid, descricao: plano.desc, categoria: plano.cat, tipo: f.tipo === "r" ? "receita" : "despesa",
      planejado: centavos(plano.val), vencimento: mk + "-" + core.pad(Math.min(plano.dia || f.dia || 1, ult)), situacao, pagoCom,
    };
  }).sort((a, b) => a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : a.gid - b.gid);
  return { mk, fixos };
}

function faturaAtualMk(cc: any, hoje: string): string {
  const y = +hoje.slice(0, 4), m = +hoje.slice(5, 7) - 1, d = new Date(hoje + "T12:00:00");
  for (const k of [0, 1, -1, 2]) {
    const dt = new Date(y, m + k, 1), p = core.periodoFatura(cc, dt.getMonth(), dt.getFullYear());
    if (d >= p.ini && d <= p.fim) return core.mesKey(dt.getMonth(), dt.getFullYear());
  }
  return core.mesKey(m, y);
}

export async function cartoes(ctx: Contexto) {
  const be = await ctx.bancoEstado(), accs = ctx.db.pluggyAccs || {};
  return {
    cartoes: ctx.db.cartoes.map((cc: any) => {
      const acc = Object.keys(accs).find((k) => accs[k] && accs[k].tipo === "CREDIT" && +accs[k].ccId === cc.id);
      const snap = acc && be ? (be.contas || []).find((a: any) => a.id === acc) : null;
      return {
        id: cc.id, nome: cc.nome, limite: centavos(cc.limite || 0) || null, diaFechamento: cc.fecha ?? null, diaVencimento: cc.vence ?? null,
        faturaAtual: faturaAtualMk(cc, ctx.hoje),
        banco: snap ? { limite: centavos(snap.creditLimit), disponivel: centavos(snap.availableCreditLimit), atualizadoEm: be.atualizado_em } : null,
      };
    }),
  };
}

export function fatura(ctx: Contexto, idTxt: string, mkTxt: string) {
  const db = ctx.db, cc = db.cartoes.find((c: any) => String(c.id) === idTxt);
  if (!cc) throw new ErroApi(404, "nao_encontrado", "Cartão não encontrado");
  const { mk, m, y } = lerMk(ctx, mkTxt);
  const p = core.periodoFatura(cc, m, y), gastos = core.gastosCC(db, cc.id, m, y);
  const soma = (t: string) => gastos.filter((l: any) => l.titular === t).reduce((s: number, l: any) => s + l.val, 0);
  const ultV = new Date(y, m + 2, 0).getDate();
  return {
    cartao: { id: cc.id, nome: cc.nome }, mk,
    janela: { inicio: core.ymd(p.ini), fim: core.ymd(p.fim) }, fechamento: core.ymd(p.fim),
    vencimento: core.avanca(y, m + 2, Math.min(cc.vence || 1, ultV), 0),
    totalEu: centavos(soma("eu")), totalFamilia: centavos(soma("fam")),
    compras: gastos.slice().sort((a: any, b: any) => a.data < b.data ? -1 : a.data > b.data ? 1 : a.id - b.id).map((l: any) => ({
      id: "k" + l.id, data: l.data, descricao: l.desc, valor: centavos(l.val), categoria: l.cat, titular: titularPub(l.titular),
      parcela: l.sub === "pa" ? { n: l.pn, total: l.pt } : null,
    })),
  };
}

export function parcelas(ctx: Contexto) {
  const st = ctx.params.get("status") || "abertas";
  if (st !== "abertas" && st !== "todas") throw new ErroApi(422, "parametro_invalido", "'status' deve ser 'abertas' ou 'todas'");
  const db = ctx.db, out: any[] = [];
  core.seriesParcelas(db, ctx.hoje).forEach((g: any) => out.push({
    id: "a" + g.pid, origem: "conta", descricao: g.desc, categoria: g.cat, parcelas: g.pt, pagas: g.pagas, restantes: g.restantes,
    valorParcela: centavos(g.val), total: centavos(g.total), termina: g.termina,
  }));
  const grupos: Record<string, any[]> = {};
  (db.ccLancs || []).filter((l: any) => l.sub === "pa" && l.pid != null).forEach((l: any) => (grupos[String(l.pid)] = grupos[String(l.pid)] || []).push(l));
  Object.keys(grupos).forEach((k) => {
    const it = grupos[k], l0 = it[0], datas = it.map((l: any) => l.data).sort();
    const pagas = it.filter((l: any) => l.data <= ctx.hoje).length, pt = l0.pt || it.length;
    out.push({
      id: "p" + k, origem: "cartao", cartao: nomeCartao(db, l0.ccId), titular: titularPub(l0.titular), descricao: l0.desc, categoria: l0.cat,
      parcelas: pt, pagas, restantes: Math.max(0, pt - pagas), valorParcela: centavos(l0.val), total: centavos(l0.val * pt), termina: datas[datas.length - 1],
    });
  });
  return { status: st, parcelas: out.filter((p) => st === "todas" || p.restantes > 0).sort((a, b) => a.termina < b.termina ? -1 : 1) };
}

export async function contas(ctx: Contexto) {
  const be = await ctx.bancoEstado();
  return {
    atualizadoEm: be ? be.atualizado_em : null,
    contas: ((be && be.contas) || []).map((a: any) => ({
      banco: a.banco, nome: a.name, tipo: a.type === "CREDIT" ? "cartao" : "conta", final: a.final,
      saldo: a.type === "CREDIT" ? null : centavos(a.balance),
      limite: a.type === "CREDIT" ? centavos(a.creditLimit) : null, disponivel: a.type === "CREDIT" ? centavos(a.availableCreditLimit) : null,
      fechamento: a.balanceCloseDate ? String(a.balanceCloseDate).slice(0, 10) : null, vencimento: a.balanceDueDate ? String(a.balanceDueDate).slice(0, 10) : null,
    })),
  };
}

export async function pendentes(ctx: Contexto) {
  const db = ctx.db, ix = core.indicesSync(db);
  const linhas = (await ctx.pendentes()).filter((r) => !ix.existing[r.pl_id]);
  const cands = core.buildSyncCandidates(db, core.dadosDePendentes(linhas), ix.existing, ix.existDV).candidates;
  core.aplicarRegrasCat(db, cands);
  const ancoras = core.sugerirAncorasCiclo(db.cfg, db.fixos, cands.filter((c: any) => c.target === "lancs"));
  const sup = core.montarFixosSup(db, cands, ancoras, []);
  const nomeFixo = (k: string) => { const f = core.fixoSup(sup, k); return f ? { gid: f.gid, mk: f.mk, descricao: f.desc } : null; };
  const itens = cands.map((c: any) => {
    const sugs = core.sugestoesFixo(c, cands, sup);
    let confianca = "baixa", motivo = "categoria pelo tipo da transação no banco";
    if (c.flag === "ja_existe") { confianca = "media"; motivo = "parecida com um lançamento já existente: " + c.dupOf; }
    else if (c.flag === "card_payment") { confianca = "alta"; motivo = "pagamento de fatura (já entra pelo cartão)"; }
    else if (c.flag === "card_credit") { confianca = "alta"; motivo = "estorno/crédito no cartão"; }
    else if (c.fxSrc === "regra") { confianca = "alta"; motivo = "regra aprendida: " + nomeFixo(c.fx)!.descricao; }
    else if (c.fxSrc === "auto") { confianca = "alta"; motivo = "valor exato do fixo " + nomeFixo(c.fx)!.descricao; }
    else if (sugs.length) { confianca = "media"; motivo = "valor próximo do fixo " + sugs[0].desc; }
    else if (c.catRegra) { confianca = "alta"; motivo = "categoria aprendida"; }
    const cartao = c.target === "cc";
    return {
      id: c.plId, data: c.data, descricao: c.desc, valor: centavos(c.val), tipo: cartao ? "despesa" : (c.tipo === "r" ? "receita" : "despesa"),
      origem: cartao ? "cartao" : "conta", conta: cartao ? null : c.banco, cartao: cartao ? nomeCartao(db, +c.ccId) : null,
      parcelas: c.installmentGroup ? c.installmentGroup.total : null,
      sugestao: {
        importar: !!c.checked, categoria: c.cat, titular: cartao ? titularPub(c.titular) : null,
        fixo: c.fx ? nomeFixo(c.fx) : (sugs[0] ? { gid: sugs[0].gid, mk: sugs[0].mk, descricao: sugs[0].desc } : null),
        possivelDuplicata: c.flag === "ja_existe" ? { descricao: c.dupOf } : null, confianca, motivo,
      },
    };
  });
  return {
    total: itens.length, itens,
    ancoras: ancoras.map((a: any) => ({ ciclo: a.mk, inicio: a.data, regra: a.regra, descricao: a.desc, valor: centavos(a.val) })),
  };
}

export function categorias(ctx: Contexto) {
  const m = (l: string[]) => (l || []).map((n) => ({ nome: n, emoji: core.emo(n) }));
  return { receita: m(ctx.db.catsR), despesa: m(ctx.db.catsE) };
}

export function cofrinhos(ctx: Contexto) {
  return { cofrinhos: (ctx.db.cofrinhos || []).map((c: any) => ({ id: c.id, nome: c.nome, saldo: centavos(core.cofSaldo(ctx.db, c.id)) })) };
}

export function familia(ctx: Contexto) {
  const db = ctx.db, mk = mkAtual(ctx), c = core.getCicloStr(db.cfg, +mk.slice(5, 7) - 1, +mk.slice(0, 4));
  const de = lerData(ctx, "de") ?? c.ini, ate = lerData(ctx, "ate") ?? c.fim;
  const it = (db.ccLancs || []).filter((l: any) => l.titular === "fam" && l.data >= de && l.data <= ate);
  const por: Record<string, number> = {};
  it.forEach((l: any) => { const n = nomeCartao(db, l.ccId) || "?"; por[n] = (por[n] || 0) + l.val; });
  return {
    de, ate, total: centavos(it.reduce((s: number, l: any) => s + l.val, 0)), quantidade: it.length,
    porCartao: Object.keys(por).map((k) => ({ cartao: k, total: centavos(por[k]) })),
  };
}
