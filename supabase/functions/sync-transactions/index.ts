// Supabase Edge Function: sync-transactions
// Dado um itemId (conexão Pluggy) da conta de quem chama, busca contas e transações e devolve ao app.
// Mantém CLIENT_ID/SECRET no servidor (secrets). Exige usuário logado e que o itemId esteja em
// dados.pluggyItems da própria conta (v137 — antes qualquer usuário logado lia qualquer item).
//
// Deploy: tools/funcoes.sh deploy sync-transactions
//
// Entrada (POST JSON): { itemId: string, from?: "YYYY-MM-DD", accountsOnly?: bool, accountIds?: string[] }
// Saída: { item, accounts: [...], transactions: [...], counts: {...} }

import { buscarContas, buscarItem, buscarTransacoes, credenciais, pluggyAuth } from "../_shared/pluggy.ts";
import { rest, usuarioDoPedido } from "../_shared/rest.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const cred = credenciais();
  if (!cred) return json({ error: "Credenciais Pluggy não configuradas no servidor." }, 500);

  const userId = await usuarioDoPedido(req);
  if (!userId) return json({ error: "Faça login novamente." }, 401);

  let itemId = "";
  let from = "";
  let accountsOnly = false;
  let accountIds: string[] | null = null;
  try {
    const body = await req.json();
    itemId = String(body?.itemId ?? "");
    from = String(body?.from ?? "");
    accountsOnly = body?.accountsOnly === true;
    if (Array.isArray(body?.accountIds)) accountIds = body.accountIds.map((x: any) => String(x));
  } catch (_) { /* ignore */ }
  if (!itemId) return json({ error: "itemId é obrigatório." }, 400);

  try {
    const r = await rest("GET", `financas?user_id=eq.${userId}&select=itens:dados->pluggyItems`);
    const itens: string[] = (r && r[0] && Array.isArray(r[0].itens)) ? r[0].itens : [];
    if (itens.indexOf(itemId) < 0) {
      return json({ error: "Conexão não encontrada nesta conta.", detail: "Se acabou de conectar, aguarde um instante e tente de novo." }, 403);
    }
  } catch (e) {
    return json({ error: "Falha ao conferir a conexão", detail: String((e as Error).message) }, 502);
  }

  try {
    const apiKey = await pluggyAuth(cred.clientId, cred.clientSecret);
    const item = await buscarItem(itemId, apiKey);   // diagnóstico: UPDATING/UPDATED/erro
    const accounts = await buscarContas(itemId, apiKey);

    // Modo "só contas": p/ a tela de configuração de importação (sem buscar transações).
    if (accountsOnly) {
      return json({ item, accounts, counts: { accounts: accounts.length, transactions: 0 } });
    }
    // Se accountIds foi passado, busca transações apenas dessas contas (ex.: exclui poupança).
    const accsToFetch = accountIds ? accounts.filter((a: any) => accountIds!.indexOf(a.id) >= 0) : accounts;
    const transactions = await buscarTransacoes(accsToFetch, from, apiKey);

    return json({
      item,
      accounts,
      transactions,
      from,
      counts: { accounts: accounts.length, transactions: transactions.length },
    });
  } catch (e) {
    return json({ error: "Falha ao sincronizar", detail: String((e as Error).message) }, 502);
  }
});
