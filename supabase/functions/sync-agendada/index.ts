// Supabase Edge Function: sync-agendada (REESTRUTURACAO.md, etapa 4)
// Chamada pelo pg_cron às 06:00 e 18:00 (Brasília). Para cada conta com conexão Pluggy
// configurada: busca as transações desde a janela (core.janelaSync), grava as novas na lista
// "a classificar" (pendentes, criado_por 'nuvem'), guarda o retrato de saldos/limites e a
// situação das conexões (banco_estado), avança a marca d'água no pacotão (com rev=eq.) e
// apaga pendentes resolvidos há mais de 90 dias. Só LÊ a Pluggy (não força atualização do item).
//
// Sem login de usuário (verify_jwt desligado): exige o header x-cron-secret igual ao secret
// SYNC_AGENDADA_SECRET. Corpo opcional {userId} roda para uma conta só (teste manual).
//
// Deploy: tools/funcoes.sh deploy sync-agendada

import * as core from "../_shared/core/index.js";
import { buscarContas, buscarItem, buscarTransacoes, credenciais, pluggyAuth } from "../_shared/pluggy.ts";
import { gravarFinancas, lerFinancas, rest } from "../_shared/rest.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Comparação em tempo constante (não vaza o segredo pelo tempo de resposta).
function iguais(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let d = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) d |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return d === 0;
}

// Marca d'água: relê e regrava só o campo, com rev=eq. (até 3 tentativas se o app gravar no meio).
async function avancarMarca(userId: string, hoje: string): Promise<boolean> {
  for (let t = 0; t < 3; t++) {
    const fin = await lerFinancas(userId);
    if (!fin) return false;
    if (fin.dados.pluggyLastSync === hoje) return true;   // 18h: já avançou de manhã — não mexe no rev
    fin.dados.pluggyLastSync = hoje;
    if (await gravarFinancas(userId, fin.rev, fin.dados) !== null) return true;
  }
  return false;
}

async function sincronizarConta(userId: string, apiKey: string, hoje: string): Promise<Record<string, unknown>> {
  const fin = await lerFinancas(userId);
  if (!fin) return { ok: false, motivo: "sem_dados" };
  const db = fin.dados || {};
  db.lancs = db.lancs || []; db.ccLancs = db.ccLancs || [];
  const itens: string[] = db.pluggyItems || [];
  const importaveis: string[] = core.contasImportaveis(db);
  if (!itens.length || !importaveis.length) return { ok: true, motivo: "sem_configuracao", novas: 0 };

  const from = core.janelaSync(db, hoje);
  const todas = { accounts: [] as any[], transactions: [] as any[] };
  const conexoes: any[] = [];
  for (const itemId of itens) {
    const item = await buscarItem(itemId, apiKey);
    const con: any = {
      itemId, nome: (db.pluggyItemNames || {})[itemId] || item.connector || "Banco",
      status: item.status ?? null, executionStatus: item.executionStatus ?? null,
      lastUpdatedAt: item.lastUpdatedAt ?? null, erro: item.error ? (item.error.message || item.error.code || String(item.error)) : null,
    };
    try {
      const accounts = core.prepararContas(db, itemId, item, await buscarContas(itemId, apiKey));
      const txs = await buscarTransacoes(accounts.filter((a: any) => importaveis.indexOf(a.id) >= 0), from, apiKey);
      todas.accounts.push(...accounts);
      todas.transactions.push(...txs);
    } catch (e) {
      con.erro = con.erro || String((e as Error).message).slice(0, 200);
    }
    conexoes.push(con);
  }

  const linhas = core.linhasPendentes(todas, core.indicesSync(db).existing)
    .map((r: any) => ({ ...r, user_id: userId, criado_por: "nuvem" }));
  if (linhas.length) await rest("POST", "pendentes", linhas, { Prefer: "resolution=ignore-duplicates,return=minimal" });

  const contas = todas.accounts.map((a: any) => ({
    id: a.id, type: a.type, subtype: a.subtype, name: a.name, final: a.number ? String(a.number).slice(-4) : null,
    banco: a.banco, balance: a.balance, creditLimit: a.creditLimit, availableCreditLimit: a.availableCreditLimit,
    balanceCloseDate: a.balanceCloseDate, balanceDueDate: a.balanceDueDate,
  }));
  const algumaFalhou = conexoes.some((c) => c.erro);
  await rest("POST", "banco_estado?on_conflict=user_id", {
    user_id: userId, atualizado_em: new Date().toISOString(), contas, conexoes,
    ultima_execucao: { em: new Date().toISOString(), novas: linhas.length, from },
  }, { Prefer: "resolution=merge-duplicates,return=minimal" });

  // Só avança a marca d'água se todas as conexões foram lidas (senão a próxima relê a janela).
  const marca = algumaFalhou ? false : await avancarMarca(userId, hoje);
  const limite = new Date(Date.now() - 90 * 86400000).toISOString();
  await rest("DELETE", `pendentes?user_id=eq.${userId}&resolvido_em=lt.${limite}`);
  return { ok: true, novas: linhas.length, conexoesComErro: conexoes.filter((c) => c.erro).length, marca };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ erro: "metodo", mensagem: "Use POST" }, 405);
  const segredo = Deno.env.get("SYNC_AGENDADA_SECRET") || "";
  if (!segredo || !iguais(req.headers.get("x-cron-secret") || "", segredo)) {
    return json({ erro: "nao_autorizado", mensagem: "Segredo ausente ou inválido" }, 401);
  }
  const cred = credenciais();
  if (!cred) return json({ erro: "config", mensagem: "Credenciais Pluggy não configuradas" }, 500);

  let so = "";
  try { so = String((await req.json())?.userId ?? ""); } catch (_) { /* corpo vazio */ }

  const hoje = core.hojeEm("America/Sao_Paulo");
  const linhas = await rest("GET", "financas?select=user_id,itens:dados->pluggyItems" + (so ? `&user_id=eq.${so}` : ""));
  const contas = (linhas || []).filter((r: any) => Array.isArray(r.itens) && r.itens.length).map((r: any) => r.user_id);

  const apiKey = await pluggyAuth(cred.clientId, cred.clientSecret);
  const resultado: any[] = [];
  for (const userId of contas) {
    try {
      resultado.push(await sincronizarConta(userId, apiKey, hoje));
    } catch (e) {
      const msg = String((e as Error).message).slice(0, 300);
      resultado.push({ ok: false, erro: msg });
      try {
        await rest("POST", "banco_estado?on_conflict=user_id",
          { user_id: userId, ultima_execucao: { em: new Date().toISOString(), erro: msg } },
          { Prefer: "resolution=merge-duplicates,return=minimal" });
      } catch (_) { /* segue para a próxima conta */ }
    }
  }
  // Resposta sem dados pessoais (vai para o log do pg_net).
  return json({ hoje, contas: resultado.length, resultado });
});
