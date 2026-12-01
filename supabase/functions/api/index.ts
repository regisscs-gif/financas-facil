// Supabase Edge Function: api — o "balcão" (REESTRUTURACAO.md, etapas 5–6). Contrato em API.md.
//
// Autenticação: Authorization: Bearer <token da chave de cliente>. A função calcula o SHA-256,
// resolve a chave (api_autenticar: ativa? escopos? usos no minuto) e PRENDE tudo ao user_id dela.
// verify_jwt desligado (o cliente não tem sessão Supabase) — a chave é a única autenticação.
// Leituras: carrega o pacotão, roda core.migrar + syncFaturas EM MEMÓRIA (nunca grava) e responde.
// Gravações (POST): exigem Idempotency-Key — a resposta fica guardada 24 h por (chave, Idempotency-Key)
// e um reenvio idêntico a recebe de novo sem gravar; mesma Idempotency-Key com outro corpo = 422.
//
// Deploy: tools/funcoes.sh deploy api

import * as core from "../_shared/core/index.js";
import { rest } from "../_shared/rest.ts";
import * as gr from "./gravacao.ts";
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

// Rotas fora do escopo 'ler': [método, padrão, escopo, handler(cliente, corpo, params, hoje, ...grupos)].
type RotaEsc = [string, RegExp, string, (cli: Cliente, corpo: any, params: URLSearchParams, hoje: string, ...g: string[]) => Promise<unknown>];
const OUTRAS: RotaEsc[] = [
  ["POST", /^\/v1\/pendentes\/([^/]+)\/resolver$/, "classificar", (cli, corpo, _p, hoje, id) => gr.resolverPendente(cli, id, corpo, hoje)],
  ["POST", /^\/v1\/sugestoes$/, "sugerir", (cli, corpo) => gr.criarSugestao(cli, corpo)],
  ["GET", /^\/v1\/sugestoes$/, "sugerir", (cli, _c, params) => gr.listarSugestoes(cli, params)],
];
const STATUS_CRIADO: Record<string, number> = { "POST /v1/sugestoes": 201 };

async function idemLer(cli: Cliente, chave: string) {
  const desde = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const r = await rest("GET", `api_idempotencia?cliente_id=eq.${cli.cliente_id}&chave=eq.${encodeURIComponent(chave)}&criado_em=gt.${desde}&select=hash_pedido,status,resposta`);
  return r && r.length ? r[0] : null;
}
async function idemGravar(cli: Cliente, chave: string, hash: string, status: number, resposta: unknown) {
  try {
    const antes = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    await rest("DELETE", `api_idempotencia?cliente_id=eq.${cli.cliente_id}&criado_em=lt.${antes}`);
    await rest("POST", "api_idempotencia?on_conflict=cliente_id,chave",
      { cliente_id: cli.cliente_id, chave, hash_pedido: hash, status, resposta, criado_em: new Date().toISOString() },
      { Prefer: "resolution=merge-duplicates,return=minimal" });
  } catch (e) { console.error("idempotencia", e); }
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
    const hoje = core.hojeEm("America/Sao_Paulo");
    const outra = OUTRAS.find(([m, re]) => m === req.method && re.test(caminho));
    if (outra) return await escrita(req, cli, caminho, outra, url.searchParams, hoje);
    const rota = req.method === "GET" ? LEITURAS.find(([re]) => re.test(caminho)) : undefined;
    if (!rota) {
      const existe = LEITURAS.some(([re]) => re.test(caminho)) || OUTRAS.some(([, re]) => re.test(caminho));
      return existe ? erro(405, "metodo_nao_permitido", "Método não aceito nesta rota") : erro(404, "rota_inexistente", "Rota não existe: " + caminho);
    }
    if (cli.escopos.indexOf("ler") < 0) return erro(403, "escopo_insuficiente", "Esta chave não tem o escopo 'ler'");

    const { db } = await gr.carregarDb(cli.user_id);   // versão migrada, só em memória
    let be: any, pend: any[] | undefined;
    const ctx: v1.Contexto = {
      db, hoje, params: url.searchParams,
      bancoEstado: async () => be !== undefined ? be : (be = ((await rest("GET", `banco_estado?user_id=eq.${cli.user_id}&select=*`)) || [])[0] || null),
      pendentes: async () => pend ?? (pend = await gr.linhasAbertas(cli.user_id)),
    };
    const grupos = caminho.match(rota[0])!.slice(1).map(decodeURIComponent);
    return json(await rota[1](ctx, ...grupos));
  } catch (e) {
    return respostaDeErro(e);
  }
});

function respostaDeErro(e: unknown): Response {
  if (e instanceof v1.ErroApi) return erro(e.status, e.codigo, e.message);
  console.error(e);
  return erro(500, "erro_interno", "Erro interno");
}

async function escrita(req: Request, cli: Cliente, caminho: string, rota: RotaEsc, params: URLSearchParams, hoje: string): Promise<Response> {
  const [metodo, re, escopo, fn] = rota;
  if (cli.escopos.indexOf(escopo) < 0) return erro(403, "escopo_insuficiente", `Esta chave não tem o escopo '${escopo}'`);
  const grupos = caminho.match(re)!.slice(1).map(decodeURIComponent);
  if (metodo === "GET") {
    try { return json(await fn(cli, null, params, hoje, ...grupos)); } catch (e) { return respostaDeErro(e); }
  }
  const chave = (req.headers.get("Idempotency-Key") || "").trim();
  if (!chave || chave.length > 200) return erro(422, "idempotency_key_obrigatoria", "Envie o header Idempotency-Key (1–200 caracteres, único por operação)");
  const texto = await req.text();
  let corpo: unknown;
  try { corpo = texto ? JSON.parse(texto) : null; } catch (_) { return erro(422, "json_invalido", "Corpo não é JSON válido"); }
  const hash = await sha256(metodo + " " + caminho + " " + texto);
  const ant = await idemLer(cli, chave);
  if (ant) {
    if (ant.hash_pedido !== hash) return erro(422, "idempotency_key_reutilizada", "Esta Idempotency-Key já foi usada com outro pedido");
    return json(ant.resposta, ant.status, { "Idempotent-Replay": "true" });
  }
  let status: number, resposta: unknown;
  try {
    resposta = await fn(cli, corpo, params, hoje, ...grupos);
    status = STATUS_CRIADO[metodo + " " + caminho] ?? 200;
  } catch (e) {
    const r = respostaDeErro(e);
    status = r.status;
    resposta = await r.json();
  }
  // 409 (conflito/repetir) e 5xx não ficam guardados: o reenvio com a mesma chave tenta de verdade.
  if (status < 500 && status !== 409) await idemGravar(cli, chave, hash, status, resposta);
  return json(resposta, status);
}
