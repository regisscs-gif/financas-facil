// Ambiente falso para testar as Edge Functions sem rede: substitui o fetch global por um
// roteador que imita o PostgREST/Auth do Supabase e a API da Pluggy, e captura o handler que
// a função registra em Deno.serve. Nada real é tocado.

export const SUPA = "https://teste.supabase.co";
export type Linha = Record<string, any>;

export class Nuvem {
  financas: Record<string, { dados: any; rev: number }> = {};
  pendentes: Linha[] = [];
  bancoEstado: Record<string, Linha> = {};
  usuarios: Record<string, string> = {};          // token → user_id
  pluggy = { accounts: {} as Record<string, any[]>, transactions: {} as Record<string, any[]>, items: {} as Record<string, any> };
  chamadas: string[] = [];
  apiClientes: Linha[] = [];
  sugestoes: Linha[] = [];
  idem: Linha[] = [];

  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    const metodo = req.method;
    const corpo = ["POST", "PATCH"].includes(metodo) ? await req.text() : "";
    this.chamadas.push(`${metodo} ${url.host}${url.pathname}`);
    const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

    if (url.host === "api.pluggy.ai") {
      if (url.pathname === "/auth") return j({ apiKey: "k" });
      const mi = url.pathname.match(/^\/items\/(.+)$/);
      if (mi) return j(this.pluggy.items[decodeURIComponent(mi[1])] ?? { id: mi[1], status: "UPDATED", connector: { name: "Itaú" } });
      if (url.pathname === "/accounts") return j({ results: this.pluggy.accounts[url.searchParams.get("itemId")!] ?? [] });
      if (url.pathname === "/v2/transactions") return j({ results: this.pluggy.transactions[url.searchParams.get("accountId")!] ?? [], next: null });
      return j({}, 404);
    }
    if (url.origin !== SUPA) return j({}, 404);
    if (url.pathname === "/auth/v1/user") {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      return this.usuarios[tok] ? j({ id: this.usuarios[tok] }) : j({ msg: "invalid" }, 401);
    }
    const tabela = url.pathname.replace("/rest/v1/", "");
    const q = url.searchParams;
    const eq = (k: string) => (q.get(k) || "").replace(/^eq\./, "");
    if (tabela === "financas") {
      if (metodo === "GET") {
        const ids = q.get("user_id") ? [eq("user_id")] : Object.keys(this.financas);
        const sel = q.get("select") || "";
        return j(ids.filter((u) => this.financas[u]).map((u) => {
          const f = this.financas[u];
          if (sel.includes("itens:dados->pluggyItems")) return sel.startsWith("user_id") ? { user_id: u, itens: f.dados.pluggyItems ?? null } : { itens: f.dados.pluggyItems ?? null };
          if (sel === "rev") return { rev: f.rev };
          return { dados: structuredClone(f.dados), rev: f.rev };
        }));
      }
      if (metodo === "PATCH") {
        const u = eq("user_id"), f = this.financas[u];
        if (!f || String(f.rev) !== eq("rev")) return j([]);
        f.dados = JSON.parse(corpo).dados; f.rev++;
        return j([{ rev: f.rev }]);
      }
    }
    if (tabela === "pendentes") {
      const u = eq("user_id");
      if (metodo === "POST") {
        for (const r of JSON.parse(corpo)) {
          if (!this.pendentes.some((p) => p.user_id === r.user_id && p.pl_id === r.pl_id)) {
            this.pendentes.push({ resolvido_em: null, criado_em: new Date().toISOString(), ...r });
          }
        }
        return new Response(null, { status: 201 });
      }
      if (metodo === "DELETE") {
        const lim = (q.get("resolvido_em") || "").replace(/^lt\./, "");
        this.pendentes = this.pendentes.filter((p) => !(p.user_id === u && p.resolvido_em && p.resolvido_em < lim));
        return new Response(null, { status: 204 });
      }
      if (metodo === "GET") {
        let rows = this.pendentes.filter((p) => p.user_id === u);
        if (q.get("select")?.includes("pl_id,conta,transacao")) rows = rows.map((p) => p); // mesmo formato
        if (q.get("resolvido_em") === "is.null") rows = rows.filter((p) => !p.resolvido_em);
        if (q.get("pl_id")) rows = rows.filter((p) => p.pl_id === eq("pl_id"));
        return j(rows);
      }
      if (metodo === "PATCH") {
        const ids = (q.get("pl_id") || "").replace(/^in\.\(|\)$/g, "").split(",").map((s) => s.replace(/"/g, ""));
        const b = JSON.parse(corpo);
        this.pendentes.filter((p) => p.user_id === u && ids.includes(p.pl_id)).forEach((p) => Object.assign(p, b));
        return new Response(null, { status: 204 });
      }
    }
    if (tabela === "rpc/api_autenticar" && metodo === "POST") {
      const h = JSON.parse(corpo).p_hash;
      const c = this.apiClientes.find((x) => x.token_hash === h && !x.revogado_em);
      if (!c) return j([]);
      c.usos = (c.usos || 0) + 1;
      c.ultimo_uso = new Date().toISOString();
      return j([{ cliente_id: c.id, user_id: c.user_id, nome: c.nome, escopos: c.escopos, usos_no_minuto: c.usos }]);
    }
    if (tabela === "sugestoes") {
      if (metodo === "POST") {
        const r = { id: "s" + (this.sugestoes.length + 1), status: "aberta", criado_em: new Date().toISOString(), resolvido_em: null, ...JSON.parse(corpo) };
        this.sugestoes.push(r);
        return j([r], 201);
      }
      if (metodo === "GET") {
        let rows = this.sugestoes.filter((r) => r.user_id === eq("user_id") && r.cliente_id === eq("cliente_id"));
        if (q.get("status")) rows = rows.filter((r) => r.status === eq("status"));
        return j(rows.slice().reverse());
      }
    }
    if (tabela === "api_idempotencia") {
      if (metodo === "GET") {
        const desde = (q.get("criado_em") || "").replace(/^gt\./, "");
        return j(this.idem.filter((r) => r.cliente_id === eq("cliente_id") && r.chave === decodeURIComponent(eq("chave")) && r.criado_em > desde));
      }
      if (metodo === "DELETE") {
        const lim = (q.get("criado_em") || "").replace(/^lt\./, "");
        this.idem = this.idem.filter((r) => !(r.cliente_id === eq("cliente_id") && r.criado_em < lim));
        return new Response(null, { status: 204 });
      }
      if (metodo === "POST") {
        const r = JSON.parse(corpo);
        this.idem = this.idem.filter((x) => !(x.cliente_id === r.cliente_id && x.chave === r.chave)).concat([r]);
        return new Response(null, { status: 201 });
      }
    }
    if (tabela === "banco_estado") {
      if (metodo === "POST") {
        const r = JSON.parse(corpo);
        this.bancoEstado[r.user_id] = { ...(this.bancoEstado[r.user_id] || {}), ...r };
        return new Response(null, { status: 201 });
      }
      if (metodo === "GET") return j(Object.values(this.bancoEstado).filter((r) => r.user_id === eq("user_id")));
    }
    return j({ message: "tabela não simulada: " + tabela }, 404);
  }
}

// Carrega uma Edge Function com o fetch falso e devolve o handler registrado em Deno.serve.
export async function carregarFuncao(nome: string, nuvem: Nuvem, env: Record<string, string> = {}): Promise<(r: Request) => Promise<Response>> {
  const base = { SUPABASE_URL: SUPA, SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", PLUGGY_CLIENT_ID: "id", PLUGGY_CLIENT_SECRET: "sec" };
  for (const [k, v] of Object.entries({ ...base, ...env })) Deno.env.set(k, v);
  globalThis.fetch = nuvem.fetch.bind(nuvem) as typeof fetch;
  let handler: ((r: Request) => Promise<Response>) | null = null;
  const serveOrig = Deno.serve;
  // deno-lint-ignore no-explicit-any
  (Deno as any).serve = (h: any) => { handler = h; return {}; };
  try {
    await import(new URL(`../../supabase/functions/${nome}/index.ts?t=${Math.random()}`, import.meta.url).href);
  } finally {
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = serveOrig;
  }
  if (!handler) throw new Error("função não registrou Deno.serve");
  return handler;
}
