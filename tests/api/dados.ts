// Dados fictícios e montagem comum dos testes da API (mesmos de tests/fixtures.py).
import { carregarFuncao, Nuvem } from "./mock.ts";

export const U = "00000000-0000-0000-0000-00000000000a";
export const OUTRO = "00000000-0000-0000-0000-00000000000b";

export async function sha256(t: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function dadosBase(): any {
  return {
    lancs: [
      { id: 10, desc: "Mercado", val: 300, data: "2026-11-12", cat: "Alimentação", tipo: "e", sub: "av" },
      { id: 11, desc: "Freela", val: 1000, data: "2026-11-20", cat: "Freelance", tipo: "r", sub: "av" },
      { id: 12, desc: "Farmácia", val: 80, data: "2026-10-15", cat: "Saúde", tipo: "e", sub: "av" },
    ],
    fixos: [
      { id: 1, gid: 1, desc: "Salário", val: 10000, dia: 5, cat: "Salário", tipo: "r", ini: "2026-01", fim: null },
      { id: 2, gid: 2, desc: "Aluguel", val: 2500, dia: 10, cat: "Moradia", tipo: "e", ini: "2026-01", fim: null },
      { id: 3, gid: 3, desc: "Internet", val: 100, dia: 15, cat: "Moradia", tipo: "e", ini: "2026-01", fim: null },
    ],
    ocorrs: [],
    cartoes: [{ id: 20, nome: "Nubank", limite: 5000, fecha: 10, vence: 17 }],
    ccLancs: [
      { id: 21, ccId: 20, desc: "Restaurante", val: 200, data: "2026-11-05", cat: "Alimentação", titular: "eu", sub: "av" },
      { id: 22, ccId: 20, desc: "Presente mae", val: 150, data: "2026-11-06", cat: "Outros", titular: "fam", sub: "av" },
      { id: 23, ccId: 20, desc: "Uber", val: 50, data: "2026-11-15", cat: "Transporte", titular: "eu", sub: "av" },
    ],
    ccPagamentos: [], contas: [],
    catsR: ["Salário", "Freelance", "Investimentos", "Outros"],
    catsE: ["Moradia", "Alimentação", "Transporte", "Saúde", "Lazer", "Educação", "Vestuário", "Outros"],
    cfg: { modelo: "cal", diaInicio: 1 },
    cofrinhos: [{ id: 1, nome: "Férias" }],
    cofrinhoMovs: [{ id: 1, cofId: 1, val: 1000, desc: "Depósito inicial", data: "2026-10-01" }],
    nid: 100, ngid: 10, noid: 1, ncid: 2, nmid: 2,
    pluggyAccs: { "acc-card": { tipo: "CREDIT", ccId: 20, configurado: true } },
  };
}

export async function montar() {
  const n = new Nuvem();
  n.financas[U] = { rev: 3, dados: dadosBase() };
  n.financas[OUTRO] = { rev: 1, dados: { ...dadosBase(), lancs: [], ccLancs: [], cofrinhos: [] } };
  n.apiClientes.push(
    { id: "c1", user_id: U, nome: "smith", token_hash: await sha256("tok-ler"), escopos: ["ler"] },
    { id: "c2", user_id: U, nome: "sem-ler", token_hash: await sha256("tok-sug"), escopos: ["sugerir"] },
    { id: "c3", user_id: U, nome: "velha", token_hash: await sha256("tok-rev"), escopos: ["ler"], revogado_em: "2026-11-01T00:00:00Z" },
    { id: "c4", user_id: OUTRO, nome: "carla", token_hash: await sha256("tok-outro"), escopos: ["ler"] },
    { id: "c5", user_id: U, nome: "smith", token_hash: await sha256("tok-smith"), escopos: ["ler", "classificar", "sugerir"] },
  );
  const h = await carregarFuncao("api", n);
  const get = async (caminho: string, tok: string | null = "tok-ler", metodo = "GET") => {
    const r = await h(new Request("https://x.supabase.co/functions/v1/api" + caminho, {
      method: metodo, headers: tok ? { Authorization: "Bearer " + tok } : {},
    }));
    return { status: r.status, corpo: await r.json(), headers: r.headers };
  };
  const post = async (caminho: string, corpo: unknown, idem: string | null = crypto.randomUUID(), tok = "tok-smith") => {
    const hd: Record<string, string> = { Authorization: "Bearer " + tok, "Content-Type": "application/json" };
    if (idem) hd["Idempotency-Key"] = idem;
    const r = await h(new Request("https://x.supabase.co/functions/v1/api" + caminho, { method: "POST", headers: hd, body: JSON.stringify(corpo) }));
    return { status: r.status, corpo: await r.json(), headers: r.headers };
  };
  return { n, get, post, h };
}

