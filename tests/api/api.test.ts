// Testes de contrato da API v1 (API.md): formato, centavos, datas, erros e isolamento por chave.
// Mesmos dados fictícios de tests/fixtures.py (Novembro/2026, ciclo calendário).
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { carregarFuncao, Nuvem } from "./mock.ts";

const U = "00000000-0000-0000-0000-00000000000a";
const OUTRO = "00000000-0000-0000-0000-00000000000b";

async function sha256(t: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function dadosBase(): any {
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

async function montar() {
  const n = new Nuvem();
  n.financas[U] = { rev: 3, dados: dadosBase() };
  n.financas[OUTRO] = { rev: 1, dados: { ...dadosBase(), lancs: [], ccLancs: [], cofrinhos: [] } };
  n.apiClientes.push(
    { id: "c1", user_id: U, nome: "smith", token_hash: await sha256("tok-ler"), escopos: ["ler"] },
    { id: "c2", user_id: U, nome: "sem-ler", token_hash: await sha256("tok-sug"), escopos: ["sugerir"] },
    { id: "c3", user_id: U, nome: "velha", token_hash: await sha256("tok-rev"), escopos: ["ler"], revogado_em: "2026-11-01T00:00:00Z" },
    { id: "c4", user_id: OUTRO, nome: "carla", token_hash: await sha256("tok-outro"), escopos: ["ler"] },
  );
  const h = await carregarFuncao("api", n);
  const get = async (caminho: string, tok: string | null = "tok-ler", metodo = "GET") => {
    const r = await h(new Request("https://x.supabase.co/functions/v1/api" + caminho, {
      method: metodo, headers: tok ? { Authorization: "Bearer " + tok } : {},
    }));
    return { status: r.status, corpo: await r.json(), headers: r.headers };
  };
  return { n, get };
}

Deno.test("api: autenticação, escopo e erros no formato padrão", async () => {
  const { get } = await montar();
  for (const [tok, st, cod] of [[null, 401, "nao_autorizado"], ["errado", 401, "nao_autorizado"], ["tok-rev", 401, "nao_autorizado"], ["tok-sug", 403, "escopo_insuficiente"]] as const) {
    const r = await get("/v1/status", tok);
    assertEquals([r.status, r.corpo.erro], [st, cod]);
    assertEquals(typeof r.corpo.mensagem, "string");
  }
  assertEquals((await get("/v1/nada")).status, 404);
  assertEquals((await get("/v1/status", "tok-ler", "POST")).status, 405);
  const r = await get("/v1/ciclos/2026-13/resumo");
  assertEquals([r.status, r.corpo.erro], [422, "parametro_invalido"]);
});

Deno.test("api: limite de 60 pedidos por minuto por chave", async () => {
  const { n, get } = await montar();
  n.apiClientes[0].usos = 60;
  const r = await get("/v1/categorias");
  assertEquals([r.status, r.corpo.erro, r.headers.get("Retry-After")], [429, "limite_excedido", "60"]);
});

Deno.test("api: resumo e limites do ciclo em centavos", async () => {
  const { get } = await montar();
  const c = (await get("/v1/ciclos/2026-11")).corpo;
  assertEquals([c.mk, c.inicio, c.fim, c.rotulo], ["2026-11", "2026-11-01", "2026-11-30", "Novembro/2026"]);
  const r = (await get("/v1/ciclos/2026-11/resumo")).corpo;
  assertEquals(r.receitas, 1100000);
  assert(Number.isInteger(r.despesas) && Number.isInteger(r.livre));
  assertEquals(r.fixos, 260000);
});

Deno.test("api: lançamentos de conta e cartão juntos, paginados", async () => {
  const { get } = await montar();
  const r = (await get("/v1/lancamentos?de=2026-11-01&ate=2026-11-30&limite=2")).corpo;
  assertEquals(r.total, 5);
  assertEquals(r.itens.map((i: any) => i.descricao), ["Freela", "Uber"]);
  assertEquals(r.proximo, "2");
  const p2 = (await get("/v1/lancamentos?de=2026-11-01&ate=2026-11-30&limite=2&cursor=2")).corpo;
  assertEquals(p2.itens.map((i: any) => i.descricao), ["Mercado", "Presente mae"]);
  const fam = p2.itens[1];
  assertEquals([fam.origem, fam.titular, fam.valor, fam.cartao], ["cartao", "familia", 15000, "Nubank"]);
  const so = (await get("/v1/lancamentos?de=2026-11-01&ate=2026-11-30&origem=conta&busca=merc")).corpo;
  assertEquals(so.itens.map((i: any) => [i.id, i.valor, i.data]), [["c10", 30000, "2026-11-12"]]);
  assertEquals((await get("/v1/lancamentos?de=12/11/2026")).status, 422);
});

Deno.test("api: fatura separa eu e família (fam nunca é despesa do usuário)", async () => {
  const { get } = await montar();
  const f = (await get("/v1/cartoes/20/faturas/2026-11")).corpo;
  assertEquals([f.totalEu, f.totalFamilia], [20000, 15000]);
  assertEquals(f.compras.map((c: any) => c.descricao), ["Restaurante", "Presente mae"]);
  assertMatch(f.vencimento, /^\d{4}-\d{2}-\d{2}$/);
  assertEquals((await get("/v1/cartoes/99/faturas/2026-11")).status, 404);
  const fam = (await get("/v1/familia?de=2026-11-01&ate=2026-11-30")).corpo;
  assertEquals([fam.total, fam.quantidade], [15000, 1]);
});

Deno.test("api: fixos, categorias, cofrinhos, contas, pendentes", async () => {
  const { n, get } = await montar();
  const fx = (await get("/v1/ciclos/2026-11/fixos")).corpo.fixos;
  assertEquals(fx.map((f: any) => [f.descricao, f.planejado, f.vencimento]),
    [["Salário", 1000000, "2026-11-05"], ["Aluguel", 250000, "2026-11-10"], ["Internet", 10000, "2026-11-15"]]);
  const cats = (await get("/v1/categorias")).corpo;
  assertEquals(cats.despesa.length, 8);
  assert(cats.despesa.every((c: any) => typeof c.emoji === "string" && c.emoji));
  const cg = (await get("/v1/ciclos/2026-11/categorias?tipo=e")).corpo.categorias;
  assertEquals(cg.find((c: any) => c.categoria === "Alimentação").total, 50000, "Mercado + Restaurante (eu)");
  assert(!cg.some((c: any) => c.categoria === "Outros" && c.total > 0), "Presente (fam) fora");
  assertEquals((await get("/v1/cofrinhos")).corpo.cofrinhos, [{ id: 1, nome: "Férias", saldo: 100000 }]);

  assertEquals((await get("/v1/contas")).corpo, { atualizadoEm: null, contas: [] });
  n.bancoEstado[U] = { user_id: U, atualizado_em: "2026-12-01T09:00:00Z", conexoes: [{ nome: "Itaú", status: "LOGIN_ERROR", erro: "Senha expirada" }],
    contas: [{ id: "acc-cc", type: "BANK", name: "Conta", final: "45-6", banco: "Itaú", balance: 1500.5 },
      { id: "acc-card", type: "CREDIT", name: "Nubank", final: "4321", banco: "Nubank", creditLimit: 5000, availableCreditLimit: 3200 }] };
  const ct = (await get("/v1/contas")).corpo.contas;
  assertEquals(ct.map((c: any) => [c.tipo, c.saldo, c.disponivel]), [["conta", 150050, null], ["cartao", null, 320000]]);
  assert(!JSON.stringify(ct).includes("acc-"), "sem ids da Pluggy");
  const st = (await get("/v1/status")).corpo;
  assertEquals([st.api, st.conexaoComProblema, st.pendentes], ["v1", true, 0]);
  const cc = (await get("/v1/cartoes")).corpo.cartoes[0];
  assertEquals([cc.limite, cc.banco.disponivel], [500000, 320000]);

  n.pendentes.push({ user_id: U, pl_id: "tx1", resolvido_em: null, conta: { id: "acc-cc", type: "BANK", banco: "Itaú", plItemId: "i" },
    transacao: { plId: "tx1", accountId: "acc-cc", accountType: "BANK", date: "2026-11-25", description: "PADARIA", amount: -12.5, category: "Food" } });
  const pe = (await get("/v1/pendentes")).corpo;
  assertEquals(pe.total, 1);
  assertEquals([pe.itens[0].id, pe.itens[0].valor, pe.itens[0].tipo, pe.itens[0].conta], ["tx1", 1250, "despesa", "Itaú"]);
  assert(["alta", "media", "baixa"].includes(pe.itens[0].sugestao.confianca));
  assertEquals((await get("/v1/status")).corpo.pendentes, 1);
});

Deno.test("api: cada chave só vê a própria conta e leitura nunca grava", async () => {
  const { n, get } = await montar();
  assertEquals((await get("/v1/cofrinhos", "tok-outro")).corpo.cofrinhos, []);
  assertEquals((await get("/v1/cofrinhos")).corpo.cofrinhos.length, 1);
  await get("/v1/ciclos/atual/resumo");
  assert(!n.chamadas.some((c) => c.startsWith("PATCH") || (c.startsWith("POST") && !c.includes("rpc/"))), "nenhuma escrita");
  assertEquals(n.financas[U].rev, 3);
});
