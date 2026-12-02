// Testes de contrato da API v1 (API.md): formato, centavos, datas, erros e isolamento por chave.
// Mesmos dados fictícios de tests/fixtures.py (Novembro/2026, ciclo calendário).
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { montar, U } from "./dados.ts";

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
  assert(fx.every((f: any) => f.diaInformado === true));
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

Deno.test("api: vencimento do fixo cai dentro do ciclo personalizado; sem dia cadastrado vem diaInformado=false", async () => {
  const { n, get } = await montar();
  const d = n.financas[U].dados;
  d.cfg = { modelo: "custom", diaInicio: 25 };                  // ciclo 2026-11 = 23/10–24/11
  d.fixos.find((f: any) => f.desc === "Internet").dia = 28;
  d.fixos.find((f: any) => f.desc === "Aluguel").dia = 0;
  const fx = (await get("/v1/ciclos/2026-11/fixos")).corpo.fixos;
  const por = Object.fromEntries(fx.map((f: any) => [f.descricao, f]));
  assertEquals([por.Internet.vencimento, por.Internet.diaInformado], ["2026-10-28", true]);
  assertEquals([por["Salário"].vencimento, por.Aluguel.diaInformado], ["2026-11-05", false]);
  assertEquals(fx.map((f: any) => f.vencimento), [...fx.map((f: any) => f.vencimento)].sort(), "ordenados por data");
});
