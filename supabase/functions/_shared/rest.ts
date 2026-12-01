// PostgREST com a service_role (só dentro das Edge Functions; a chave nunca sai do Supabase).
// Toda consulta aqui recebe o user_id explicitamente — quem chama é responsável por fixá-lo
// (JWT do usuário, chave de cliente da API, ou a lista de contas na sync agendada).

const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", ...extra };
}

export async function rest(metodo: string, caminho: string, corpo?: unknown, extra: Record<string, string> = {}): Promise<any> {
  const res = await fetch(`${SUPA_URL}/rest/v1/${caminho}`, {
    method: metodo,
    headers: headers(extra),
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`${metodo} ${caminho.split("?")[0]} → ${res.status}: ${txt.slice(0, 300)}`);
  return txt ? JSON.parse(txt) : null;
}

// Linha do pacotão do usuário: {dados, rev} ou null.
export async function lerFinancas(userId: string): Promise<{ dados: any; rev: number } | null> {
  const r = await rest("GET", `financas?user_id=eq.${userId}&select=dados,rev`);
  return r && r.length ? r[0] : null;
}

// Grava o pacotão só se ninguém gravou desde a leitura (rev=eq.). Devolve o rev novo ou null (conflito).
export async function gravarFinancas(userId: string, rev: number, dados: unknown): Promise<number | null> {
  const r = await rest("PATCH", `financas?user_id=eq.${userId}&rev=eq.${rev}&select=rev`,
    { dados, updated_at: new Date().toISOString() }, { Prefer: "return=representation" });
  return r && r.length ? r[0].rev : null;
}

// user_id do usuário logado que chamou a função, validado pelo próprio Auth do Supabase
// (não confia só no gateway: funciona mesmo se verify_jwt for desligado por engano).
export async function usuarioDoPedido(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+/i.test(auth)) return null;
  const res = await fetch(`${SUPA_URL}/auth/v1/user`, {
    headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? SERVICE_KEY, Authorization: auth },
  });
  if (!res.ok) return null;
  const u = await res.json();
  return u && u.id ? String(u.id) : null;
}
