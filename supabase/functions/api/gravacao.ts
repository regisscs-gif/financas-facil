// Gravações da v1 (etapa 6): classificar pendentes (escopo 'classificar') e sugestões ('sugerir').
// Toda gravação no pacotão: lê dados+rev → migra → aplica o COMANDO do core/ → PATCH com rev=eq.
// (0 linhas = alguém gravou no meio → 409 'conflito'; o cliente tenta de novo).

import * as coreJs from "../_shared/core/index.js";
import { gravarFinancas, lerFinancas, rest } from "../_shared/rest.ts";
import { centavos, ErroApi } from "./v1.ts";

// deno-lint-ignore no-explicit-any
const core: any = coreJs;

export interface Cliente { cliente_id: string; user_id: string; nome: string; escopos: string[] }

export function dbPadrao(): any {
  return { lancs: [], fixos: [], ocorrs: [], cartoes: [], ccLancs: [], ccPagamentos: [], contas: [], catsR: [], catsE: [],
    cfg: { modelo: "cal", diaInicio: 1 }, cofrinhos: [], cofrinhoMovs: [], nid: 1, ngid: 1, noid: 1, ncid: 1, nmid: 1 };
}

// Pacotão migrado + faturas em dia (como o app vê ao abrir) e o rev lido.
export async function carregarDb(userId: string): Promise<{ db: any; rev: number }> {
  const fin = await lerFinancas(userId);
  if (!fin) throw new ErroApi(404, "sem_dados", "Conta sem dados");
  const db = Object.assign(dbPadrao(), fin.dados || {});
  core.migrar(db);
  core.syncFaturas(db);
  return { db, rev: fin.rev };
}

export async function linhasAbertas(userId: string): Promise<any[]> {
  return (await rest("GET", `pendentes?user_id=eq.${userId}&resolvido_em=is.null&select=pl_id,conta,transacao&order=criado_em`)) || [];
}

// Candidatos da lista "a classificar" — a MESMA montagem para ler (GET) e resolver (POST):
// todas as linhas abertas, regras de categoria, vínculos de fixo sem âncoras provisórias.
export function montarTriagem(db: any, linhas: any[]) {
  const ix = core.indicesSync(db);
  const abertas = linhas.filter((r) => !ix.existing[r.pl_id]);
  const cands = core.buildSyncCandidates(db, core.dadosDePendentes(abertas), ix.existing, ix.existDV).candidates;
  core.aplicarRegrasCat(db, cands);
  const fixosSup = core.montarFixosSup(db, cands, [], []);
  return { cands, fixosSup, jaResolvidas: linhas.filter((r) => ix.existing[r.pl_id]).map((r) => r.pl_id) };
}

async function marcarPendentes(userId: string, ids: string[], resolucao: string, por: string) {
  if (!ids.length) return;
  const lista = ids.map((i) => '"' + String(i).replace(/"/g, "") + '"').join(",");
  await rest("PATCH", `pendentes?user_id=eq.${userId}&pl_id=in.(${encodeURIComponent(lista)})`,
    { resolvido_em: new Date().toISOString(), resolucao, resolvido_por: por }, { Prefer: "return=minimal" });
}

const ERRO_HTTP: Record<string, number> = { nao_encontrado: 404 };

// POST /v1/pendentes/{id}/resolver  {acao, categoria?, titular?, fixo?, lembrar?}
export async function resolverPendente(cli: Cliente, id: string, corpo: any, hoje: string) {
  if (!corpo || typeof corpo !== "object") throw new ErroApi(422, "parametro_invalido", "Corpo JSON obrigatório");
  const { db, rev } = await carregarDb(cli.user_id);
  const linhas = await linhasAbertas(cli.user_id);
  const t = montarTriagem(db, linhas);
  if (t.jaResolvidas.indexOf(id) >= 0 || !t.cands.some((c: any) => c.plId === id || (c.plIds || []).indexOf(id) >= 0)) {
    const r = await rest("GET", `pendentes?user_id=eq.${cli.user_id}&pl_id=eq.${encodeURIComponent(id)}&select=resolucao,resolvido_por`);
    if ((r && r.length && r[0].resolucao) || t.jaResolvidas.indexOf(id) >= 0) {
      if (t.jaResolvidas.indexOf(id) >= 0) await marcarPendentes(cli.user_id, [id], "existente", "api").catch(() => {});
      throw new ErroApi(409, "ja_resolvido", "Este item já foi resolvido" + (r && r[0] && r[0].resolvido_por ? " (por " + r[0].resolvido_por + ")" : ""));
    }
    throw new ErroApi(404, "nao_encontrado", "Item " + id + " não está na lista a classificar");
  }
  let titular = corpo.titular;
  if (titular === "familia") titular = "fam";
  else if (titular === "fam") titular = "invalido";       // o contrato público usa "familia"
  let fixo = corpo.fixo;
  if (fixo !== undefined && fixo !== null) {
    if (typeof fixo !== "object" || !Number.isInteger(fixo.gid) || !/^\d{4}-\d{2}$/.test(String(fixo.mk))) {
      throw new ErroApi(422, "parametro_invalido", "fixo deve ser {gid: inteiro, mk: 'YYYY-MM'} ou null");
    }
    fixo = { gid: fixo.gid, mk: fixo.mk };
  }
  if (corpo.lembrar !== undefined && typeof corpo.lembrar !== "boolean") throw new ErroApi(422, "parametro_invalido", "lembrar deve ser true/false");
  const r = core.resolverPendente(db, {
    cands: t.cands, fixosSup: t.fixosSup, id, acao: corpo.acao, cat: corpo.categoria, titular, fixo, lembrar: corpo.lembrar,
    hoje, agora: new Date().toISOString(), autor: cli.nome,
  });
  if (!r.ok) throw new ErroApi(ERRO_HTTP[r.erro] ?? 422, r.erro, r.mensagem);
  if (await gravarFinancas(cli.user_id, rev, db) === null) {
    throw new ErroApi(409, "conflito", "Os dados mudaram enquanto o pedido era processado; tente de novo");
  }
  // O pacotão já tem o resultado; se marcar a linha falhar, a próxima leitura a dá por 'existente'.
  try { await marcarPendentes(cli.user_id, r.ids, r.resolucao, cli.nome); } catch (_) { /* autocorrige */ }
  return {
    id, resolucao: r.resolucao, categoria: r.categoria, fixo: r.fixo,
    criados: r.criados.map((c: any) => (c.origem === "conta" ? "c" : "k") + c.id),
  };
}

// ── sugestões ──
const MAX_ABERTAS = 100;

function lancPorIdPublico(db: any, idPub: unknown): { origem: "lanc" | "cc"; l: any } | null {
  const m = String(idPub ?? "").match(/^([ck])(\d+)$/);
  if (!m) return null;
  const arr = m[1] === "c" ? db.lancs : (db.ccLancs || []);
  const l = arr.find((x: any) => x.id === +m[2]);
  return l ? { origem: m[1] === "c" ? "lanc" : "cc", l } : null;
}

// Valida a sugestão contra os dados atuais e devolve {alvo, dados} normalizados.
function validarSugestao(db: any, tipo: string, alvo: any, dados: any): { alvo: any; dados: any } {
  if (tipo === "recategorizar") {
    const ref = lancPorIdPublico(db, alvo && alvo.lancamento);
    if (!ref) throw new ErroApi(422, "alvo_invalido", "alvo.lancamento deve ser o id de um lançamento existente (ex.: 'c10', 'k21')");
    if (ref.l.sub === "fat") throw new ErroApi(422, "alvo_invalido", "A categoria da linha de fatura é fixa");
    const t = ref.origem === "cc" ? "e" : ref.l.tipo;
    const cat = dados && dados.categoria;
    if (core.catsDoTipo(db, t).indexOf(cat) < 0) throw new ErroApi(422, "categoria_invalida", `Categoria "${cat}" não existe para ${t === "r" ? "receita" : "despesa"}`);
    if (cat === ref.l.cat) throw new ErroApi(422, "sem_mudanca", "O lançamento já está nessa categoria");
    return {
      alvo: { lancamento: alvo.lancamento },
      dados: { categoria: cat, categoriaAtual: ref.l.cat, descricao: ref.l.desc, data: ref.l.data, valor: centavos(ref.l.val) },
    };
  }
  if (tipo === "nova_categoria") {
    const nome = String((dados && dados.nome) || "").trim();
    const tp = dados && dados.tipo;
    if (tp !== "despesa" && tp !== "receita") throw new ErroApi(422, "parametro_invalido", "dados.tipo deve ser 'despesa' ou 'receita'");
    if (!nome || nome.length > 40) throw new ErroApi(422, "parametro_invalido", "dados.nome obrigatório (até 40 caracteres)");
    if (core.catsDoTipo(db, tp === "despesa" ? "e" : "r").indexOf(nome) >= 0) throw new ErroApi(422, "sem_mudanca", "Essa categoria já existe");
    return { alvo: null, dados: { nome, tipo: tp } };
  }
  if (tipo === "outro") {
    const d = dados ?? {};
    if (typeof d !== "object" || JSON.stringify(d).length > 2000) throw new ErroApi(422, "parametro_invalido", "dados deve ser um objeto de até 2000 caracteres");
    return { alvo: alvo ?? null, dados: d };
  }
  throw new ErroApi(422, "parametro_invalido", "tipo deve ser 'recategorizar', 'nova_categoria' ou 'outro'");
}

// POST /v1/sugestoes  {tipo, alvo?, dados, motivo}
export async function criarSugestao(cli: Cliente, corpo: any) {
  if (!corpo || typeof corpo !== "object") throw new ErroApi(422, "parametro_invalido", "Corpo JSON obrigatório");
  const motivo = typeof corpo.motivo === "string" ? corpo.motivo.trim() : "";
  if (!motivo || motivo.length > 500) throw new ErroApi(422, "parametro_invalido", "motivo obrigatório (até 500 caracteres)");
  const { db } = await carregarDb(cli.user_id);
  const v = validarSugestao(db, corpo.tipo, corpo.alvo, corpo.dados);
  const abertas = (await rest("GET", `sugestoes?user_id=eq.${cli.user_id}&cliente_id=eq.${cli.cliente_id}&status=eq.aberta&select=id`)) || [];
  if (abertas.length >= MAX_ABERTAS) throw new ErroApi(422, "limite_sugestoes", `Já há ${MAX_ABERTAS} sugestões abertas desta chave`);
  const r = await rest("POST", "sugestoes?select=id,status,criado_em", {
    user_id: cli.user_id, cliente_id: cli.cliente_id, autor: cli.nome, tipo: corpo.tipo, alvo: v.alvo, dados: v.dados, motivo,
  }, { Prefer: "return=representation" });
  return { id: r[0].id, status: r[0].status, criadoEm: r[0].criado_em };
}

// GET /v1/sugestoes?status=aberta|aceita|recusada|todas — as desta chave.
export async function listarSugestoes(cli: Cliente, params: URLSearchParams) {
  const st = params.get("status") || "todas";
  if (["aberta", "aceita", "recusada", "todas"].indexOf(st) < 0) throw new ErroApi(422, "parametro_invalido", "status deve ser aberta, aceita, recusada ou todas");
  const rows = (await rest("GET", `sugestoes?user_id=eq.${cli.user_id}&cliente_id=eq.${cli.cliente_id}` +
    (st === "todas" ? "" : `&status=eq.${st}`) + "&select=id,tipo,alvo,dados,motivo,status,criado_em,resolvido_em&order=criado_em.desc&limit=200")) || [];
  return {
    sugestoes: rows.map((s: any) => ({ id: s.id, tipo: s.tipo, alvo: s.alvo, dados: s.dados, motivo: s.motivo, status: s.status, criadoEm: s.criado_em, resolvidoEm: s.resolvido_em })),
  };
}
