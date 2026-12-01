// Acesso à Pluggy compartilhado pelas Edge Functions (sync-transactions e sync-agendada).
// As credenciais (PLUGGY_CLIENT_ID/SECRET) só existem nos secrets do Supabase.
//
// Gotchas (verificados em pluggy/*.js):
// - /transactions é 410 → GET /v2/transactions; `next` já é a querystring da próxima página.
// - A v2 não aceita from/to: filtramos a data aqui e paramos de paginar ao cruzar o `from`
//   (a v2 devolve da mais nova para a mais antiga).
// - Direção: amount < 0 = saída na conta; no cartão o sinal/type não são confiáveis (o app decide).

export const PLUGGY_BASE = "https://api.pluggy.ai";

export function credenciais(): { clientId: string; clientSecret: string } | null {
  const clientId = Deno.env.get("PLUGGY_CLIENT_ID") ?? Deno.env.get("CLIENT_ID");
  const clientSecret = Deno.env.get("PLUGGY_CLIENT_SECRET") ?? Deno.env.get("CLIENT_SECRET");
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export async function pluggyAuth(clientId: string, clientSecret: string): Promise<string> {
  const res = await fetch(`${PLUGGY_BASE}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  if (!res.ok) throw new Error(`auth ${res.status}: ${await res.text()}`);
  const { apiKey } = await res.json();
  return apiKey;
}

export async function getJson(url: string, apiKey: string): Promise<any> {
  const res = await fetch(url, { headers: { "X-API-KEY": apiKey } });
  if (!res.ok) throw new Error(`${url} → ${res.status}: ${await res.text()}`);
  return res.json();
}

// Situação da conexão (UPDATED/UPDATING/LOGIN_ERROR/OUTDATED…) — nunca devolve credenciais.
export async function buscarItem(itemId: string, apiKey: string): Promise<any> {
  try {
    const it = await getJson(`${PLUGGY_BASE}/items/${encodeURIComponent(itemId)}`, apiKey);
    return {
      id: it.id,
      status: it.status,
      executionStatus: it.executionStatus,
      lastUpdatedAt: it.lastUpdatedAt,
      connector: it.connector?.name,
      error: it.error ?? null,
    };
  } catch (e) {
    return { error: String((e as Error).message) };
  }
}

export async function buscarContas(itemId: string, apiKey: string): Promise<any[]> {
  const accResp = await getJson(`${PLUGGY_BASE}/accounts?itemId=${encodeURIComponent(itemId)}`, apiKey);
  return (accResp.results ?? []).map((a: any) => ({
    id: a.id,
    type: a.type,           // BANK | CREDIT
    subtype: a.subtype,
    name: a.name,
    number: a.number,
    balance: a.balance,
    currencyCode: a.currencyCode,
    creditLimit: a.creditData?.creditLimit ?? null,
    availableCreditLimit: a.creditData?.availableCreditLimit ?? null,
    balanceCloseDate: a.creditData?.balanceCloseDate ?? null,
    balanceDueDate: a.creditData?.balanceDueDate ?? null,
    txCount: 0,
  }));
}

// Transações das contas dadas desde `from` (YYYY-MM-DD; vazio = todas), no formato do app.
export async function buscarTransacoes(accs: any[], from: string, apiKey: string): Promise<any[]> {
  const transactions: any[] = [];
  for (const acc of accs) {
    let url: string | null = `${PLUGGY_BASE}/v2/transactions?accountId=${encodeURIComponent(acc.id)}`;
    let guard = 0;
    let sawOlder = false;
    while (url && guard < 200) {
      const tResp = await getJson(url, apiKey);
      for (const t of (tResp.results ?? [])) {
        const d = (t.date || "").slice(0, 10);
        if (from && d < from) { sawOlder = true; continue; }
        acc.txCount++;
        const cc = t.creditCardMetadata || null;
        transactions.push({
          plId: t.id,                     // id estável da Pluggy (dedup)
          accountId: acc.id,
          accountType: acc.type,          // BANK | CREDIT
          date: d,
          description: t.description || t.descriptionRaw,
          amount: t.amount,
          category: t.category,
          categoryId: t.categoryId,
          status: t.status,               // POSTED | PENDING
          installment: cc ? { n: cc.installmentNumber, total: cc.totalInstallments } : null,
          currencyCode: t.currencyCode,
        });
      }
      if (from && sawOlder) break; // já passou da data de corte
      const next = tResp.next;
      url = next
        ? (String(next).startsWith("http")
            ? String(next)
            : `${PLUGGY_BASE}/v2/transactions${String(next).startsWith("?") ? next : "?" + next}`)
        : null;
      guard++;
    }
  }
  return transactions;
}
