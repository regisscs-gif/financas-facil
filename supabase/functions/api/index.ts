// Supabase Edge Function: api — o "balcão" (REESTRUTURACAO.md, etapas 5–6). Contrato em API.md.
//
// Autenticação: Authorization: Bearer <token da chave de cliente>. A função calcula o SHA-256,
// resolve a chave (api_autenticar: ativa? escopos? usos no minuto) e PRENDE tudo ao user_id dela.
// verify_jwt desligado (o cliente não tem sessão Supabase) — a chave é a única autenticação.
// Leituras: carrega o pacotão, roda core.migrar + syncFaturas EM MEMÓRIA (nunca grava) e responde.
//
// Deploy: tools/funcoes.sh deploy api

import * as core from "../_shared/core/index.js";
import { lerFinancas, rest } from "../_shared/rest.ts";
import * as v1 from "./v1.ts";

const LIMITE_POR_MINUTO = 60;
// Versão do app em produção (secret APP_VERSION, atualizado no deploy) — informativa em /v1/status.
const APP_VERSION = Deno.env.get("APP_VERSION") ?? null;

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...extra } });
}
const erro = (status: number, codigo: string, mensagem: string, extra: Record<string, string> = {}) =>
  json({ erro: codigo, mensagem }, status, extra);

async function sha256(txt: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt));
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Cliente = { cliente_id: string; user_id: string; nome: string; escopos: string[]; usos_no_minuto: number };

async function autenticar(req: Request): Promise<Cliente | null> {
  const m = (req.headers.get("Authorization") || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  const r = await rest("POST", "rpc/api_autenticar", { p_hash: await sha256(m[1]) });
  return r && r.length ? r[0] : null;
}

// Rotas de leitura (escopo 'ler'): [padrão, handler(ctx, ...grupos)].
type Rota = [RegExp, (ctx: v1.Contexto, ...g: string[]) => unknown];
const LEITURAS: Rota[] = [
  [/^\/v1\/status$/, (ctx) => v1.status(ctx, APP_VERSION)],
  [/^\/v1\/ciclos\/([^/]+)$/, (ctx, mk) => v1.ciclo(ctx, mk)],
  [/^\/v1\/ciclos\/([^/]+)\/resumo$/, (ctx, mk) => v1.resumo(ctx, mk)],
  [/^\/v1\/ciclos\/([^/]+)\/categorias$/, (ctx, mk) => v1.categoriasDoCiclo(ctx, mk)],
  [/^\/v1\/ciclos\/([^/]+)\/fixos$/, (ctx, mk) => v1.fixosDoCiclo(ctx, mk)],
  [/^\/v1\/lancamentos$/, (ctx) => v1.lancamentos(ctx)],
  [/^\/v1\/cartoes$/, (ctx) => v1.cartoes(ctx)],
  [/^\/v1\/cartoes\/([^/]+)\/faturas\/([^/]+)$/, (ctx, id, mk) => v1.fatura(ctx, id, mk)],
  [/^\/v1\/parcelas$/, (ctx) => v1.parcelas(ctx)],
  [/^\/v1\/contas$/, (ctx) => v1.contas(ctx)],
  [/^\/v1\/pendentes$/, (ctx) => v1.pendentes(ctx)],
  [/^\/v1\/categorias$/, (ctx) => v1.categorias(ctx)],
  [/^\/v1\/cofrinhos$/, (ctx) => v1.cofrinhos(ctx)],
  [/^\/v1\/familia$/, (ctx) => v1.familia(ctx)],
];

function dbPadrao(): any {
  return { lancs: [], fixos: [], ocorrs: [], cartoes: [], ccLancs: [], ccPagamentos: [], contas: [], catsR: [], catsE: [],
    cfg: { modelo: "cal", diaInicio: 1 }, cofrinhos: [], cofrinhoMovs: [], nid: 1, ngid: 1, noid: 1, ncid: 1, nmid: 1 };
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  // O gateway entrega o caminho com o prefixo da função (/api/... ou /functions/v1/api/...).
  const caminho = url.pathname.replace(/^.*?\/api(?=\/v\d+\/|$)/, "") || "/";
  try {
    const cli = await autenticar(req);
    if (!cli) return erro(401, "nao_autorizado", "Chave ausente, inválida ou revogada");
    if (cli.usos_no_minuto > LIMITE_POR_MINUTO) {
      return erro(429, "limite_excedido", `Mais de ${LIMITE_POR_MINUTO} pedidos por minuto`, { "Retry-After": "60" });
    }
    if (req.method !== "GET") {
      const existe = LEITURAS.some(([re]) => re.test(caminho));
      return existe ? erro(405, "metodo_nao_permitido", "Use GET nesta rota") : erro(404, "rota_inexistente", "Rota não existe: " + caminho);
    }
    const rota = LEITURAS.find(([re]) => re.test(caminho));
    if (!rota) return erro(404, "rota_inexistente", "Rota não existe: " + caminho);
    if (cli.escopos.indexOf("ler") < 0) return erro(403, "escopo_insuficiente", "Esta chave não tem o escopo 'ler'");

    const fin = await lerFinancas(cli.user_id);
    if (!fin) return erro(404, "sem_dados", "Conta sem dados");
    const db = Object.assign(dbPadrao(), fin.dados || {});
    core.migrar(db);          // a API sempre lê pela versão migrada (só em memória)
    core.syncFaturas(db);
    let be: any, pend: any[] | undefined;
    const ctx: v1.Contexto = {
      db, hoje: core.hojeEm("America/Sao_Paulo"), params: url.searchParams,
      bancoEstado: async () => be !== undefined ? be : (be = ((await rest("GET", `banco_estado?user_id=eq.${cli.user_id}&select=*`)) || [])[0] || null),
      pendentes: async () => pend ?? (pend = (await rest("GET", `pendentes?user_id=eq.${cli.user_id}&resolvido_em=is.null&select=pl_id,conta,transacao&order=criado_em`)) || []),
    };
    const grupos = caminho.match(rota[0])!.slice(1).map(decodeURIComponent);
    return json(await rota[1](ctx, ...grupos));
  } catch (e) {
    if (e instanceof v1.ErroApi) return erro(e.status, e.codigo, e.message);
    console.error(e);
    return erro(500, "erro_interno", "Erro interno");
  }
});
