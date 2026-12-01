// Testes de contrato das gravações da API v1 (etapa 6): classificar pendentes, sugestões,
// Idempotency-Key, escopos e conflito de rev.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { montar, U } from "./dados.ts";
import type { Nuvem } from "./mock.ts";

function pendente(n: Nuvem, plId: string, desc: string, amount: number, date = "2026-11-15") {
  n.financas[U].dados.pluggyAccs["acc-cc"] = { tipo: "BANK", incluir: true, configurado: true };
  n.pendentes.push({ user_id: U, pl_id: plId, resolvido_em: null, conta: { id: "acc-cc", type: "BANK", banco: "Itaú", plItemId: "i" },
    transacao: { plId, accountId: "acc-cc", accountType: "BANK", date, description: desc, amount, category: "" } });
}

Deno.test("gravação: escopo, Idempotency-Key obrigatória e JSON inválido", async () => {
  const { n, post } = await montar();
  pendente(n, "tx1", "PIX VIVO", -100);
  let r = await post("/v1/pendentes/tx1/resolver", { acao: "importar" }, crypto.randomUUID(), "tok-ler");
  assertEquals([r.status, r.corpo.erro], [403, "escopo_insuficiente"]);
  r = await post("/v1/pendentes/tx1/resolver", { acao: "importar" }, null);
  assertEquals([r.status, r.corpo.erro], [422, "idempotency_key_obrigatoria"]);
  assertEquals(n.financas[U].rev, 3, "nada gravado");
});

Deno.test("resolver: importa ligado ao fixo, grava com rev, marca a linha e registra autoria", async () => {
  const { n, get, post } = await montar();
  pendente(n, "tx1", "PIX VIVO", -100);
  pendente(n, "tx2", "PADARIA", -12.5, "2026-11-16");
  const lista = (await get("/v1/pendentes", "tok-smith")).corpo;
  const it = lista.itens.find((i: any) => i.id === "tx1");
  assertEquals(it.sugestao.fixo, { gid: 3, mk: "2026-11", descricao: "Internet" }, "valor exato do fixo Internet");
  const r = await post("/v1/pendentes/tx1/resolver", { acao: "importar", fixo: { gid: 3, mk: "2026-11" } }, "k-1");
  assertEquals(r.status, 200, JSON.stringify(r.corpo));
  assertEquals([r.corpo.resolucao, r.corpo.categoria, r.corpo.fixo.descricao], ["importado", "Moradia", "Internet"]);
  assertEquals(r.corpo.criados.length, 1);
  const d = n.financas[U].dados;
  assertEquals(n.financas[U].rev, 4);
  const l = d.lancs.find((x: any) => x.plId === "tx1");
  assertEquals([l.subGid, l.autor, "c" + l.id], [3, "smith", r.corpo.criados[0]]);
  assert(d.ocorrs.some((o: any) => o.gid === 3 && o.mk === "2026-11" && o.deleted && o.subVal === 100));
  assertEquals(d.ajustesExternos.at(-1).autor, "smith");
  const linha = n.pendentes.find((p) => p.pl_id === "tx1")!;
  assertEquals([linha.resolucao, linha.resolvido_por], ["importado", "smith"]);
  assertEquals((await get("/v1/pendentes", "tok-smith")).corpo.itens.map((i: any) => i.id), ["tx2"]);

  // reenvio idêntico: mesma resposta, sem gravar de novo
  const rep = await post("/v1/pendentes/tx1/resolver", { acao: "importar", fixo: { gid: 3, mk: "2026-11" } }, "k-1");
  assertEquals([rep.status, rep.headers.get("Idempotent-Replay"), rep.corpo], [200, "true", r.corpo]);
  assertEquals(n.financas[U].rev, 4);
  // mesma chave com outro pedido → 422; outra chave no item já resolvido → 409
  assertEquals((await post("/v1/pendentes/tx2/resolver", { acao: "ignorar" }, "k-1")).corpo.erro, "idempotency_key_reutilizada");
  const de = await post("/v1/pendentes/tx1/resolver", { acao: "importar" }, "k-2");
  assertEquals([de.status, de.corpo.erro], [409, "ja_resolvido"]);
  assertEquals((await post("/v1/pendentes/nada/resolver", { acao: "importar" })).status, 404);

  // ignorar → pluggyIgnored; categoria inválida → 422 sem gravar
  assertEquals((await post("/v1/pendentes/tx2/resolver", { acao: "importar", categoria: "Inexistente" })).corpo.erro, "categoria_invalida");
  assertEquals(n.financas[U].rev, 4);
  const ig = await post("/v1/pendentes/tx2/resolver", { acao: "ignorar" });
  assertEquals([ig.status, ig.corpo.resolucao], [200, "ignorado"]);
  assertEquals(n.financas[U].dados.pluggyIgnored.tx2.desc, "PADARIA");
});

Deno.test("resolver: o app gravando no meio → 409 'conflito' (não guardado; o reenvio grava de verdade)", async () => {
  const { n, post } = await montar();
  pendente(n, "tx1", "PADARIA", -12.5);
  const fetchOrig = globalThis.fetch;
  let uma = true;
  globalThis.fetch = (async (i: any, init?: any) => {
    const req = i instanceof Request ? i : new Request(String(i), init);
    if (req.method === "PATCH" && req.url.includes("/financas") && uma) { uma = false; n.financas[U].rev++; }
    return fetchOrig(req);
  }) as typeof fetch;
  const r = await post("/v1/pendentes/tx1/resolver", { acao: "importar" }, "k-c");
  globalThis.fetch = fetchOrig;
  assertEquals([r.status, r.corpo.erro], [409, "conflito"]);
  assert(!n.financas[U].dados.lancs.some((l: any) => l.plId === "tx1"));
  assertEquals(n.pendentes[0].resolvido_em, null);
  const de = await post("/v1/pendentes/tx1/resolver", { acao: "importar" }, "k-c");
  assertEquals(de.status, 200);
  assert(n.financas[U].dados.lancs.some((l: any) => l.plId === "tx1"));
});

Deno.test("sugestões: valida contra os dados, cria aberta, lista só as da chave", async () => {
  const { n, get, post } = await montar();
  for (const [corpo, cod] of [
    [{ tipo: "recategorizar", alvo: { lancamento: "c10" }, dados: { categoria: "Lazer" } }, "parametro_invalido"],   // sem motivo
    [{ tipo: "recategorizar", alvo: { lancamento: "c999" }, dados: { categoria: "Lazer" }, motivo: "x" }, "alvo_invalido"],
    [{ tipo: "recategorizar", alvo: { lancamento: "c10" }, dados: { categoria: "Nada" }, motivo: "x" }, "categoria_invalida"],
    [{ tipo: "recategorizar", alvo: { lancamento: "c10" }, dados: { categoria: "Alimentação" }, motivo: "x" }, "sem_mudanca"],
    [{ tipo: "nova_categoria", dados: { nome: "Lazer", tipo: "despesa" }, motivo: "x" }, "sem_mudanca"],
    [{ tipo: "apagar", motivo: "x" }, "parametro_invalido"],
  ] as const) {
    const r = await post("/v1/sugestoes", corpo);
    assertEquals([r.status, r.corpo.erro], [422, cod], JSON.stringify(corpo));
  }
  const r = await post("/v1/sugestoes", { tipo: "recategorizar", alvo: { lancamento: "k21" }, dados: { categoria: "Lazer" }, motivo: "Restaurante de fim de semana" }, "s-1");
  assertEquals([r.status, r.corpo.status], [201, "aberta"]);
  assertEquals((await post("/v1/sugestoes", { tipo: "recategorizar", alvo: { lancamento: "k21" }, dados: { categoria: "Lazer" }, motivo: "Restaurante de fim de semana" }, "s-1")).corpo.id, r.corpo.id, "idempotente");
  await post("/v1/sugestoes", { tipo: "nova_categoria", dados: { nome: "Pets", tipo: "despesa" }, motivo: "Ração aparece todo mês" });
  assertEquals(n.sugestoes.length, 2);
  assertEquals(n.sugestoes[0].dados, { categoria: "Lazer", categoriaAtual: "Alimentação", descricao: "Restaurante", data: "2026-11-05", valor: 20000 });
  assertEquals([n.sugestoes[0].autor, n.sugestoes[0].cliente_id, n.sugestoes[0].user_id], ["smith", "c5", U]);
  const l = (await get("/v1/sugestoes?status=aberta", "tok-smith")).corpo.sugestoes;
  assertEquals(l.map((s: any) => s.tipo), ["nova_categoria", "recategorizar"]);
  assertEquals((await get("/v1/sugestoes", "tok-ler")).status, 403);
  assertEquals(n.financas[U].rev, 3, "sugerir nunca grava no pacotão");
});
