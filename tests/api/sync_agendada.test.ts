// Testes das Edge Functions da etapa 4: sync-agendada e a checagem de dono da sync-transactions.
// deno test --allow-env --allow-read tests/api/  (via tests/run.py, depois de tools/funcoes.sh check)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { carregarFuncao, Nuvem } from "./mock.ts";

const SEGREDO = "s3gr3d0";
const U = "00000000-0000-0000-0000-00000000000a";

function nuvemBase(): Nuvem {
  const n = new Nuvem();
  n.financas[U] = {
    rev: 5,
    dados: {
      lancs: [{ id: 1, sub: "imp", tipo: "e", desc: "JA", val: 10, data: "2026-11-20", plId: "ja" }],
      ccLancs: [], fixos: [], ocorrs: [], cartoes: [{ id: 20, nome: "Nubank", fecha: 10, vence: 17 }],
      cfg: { modelo: "cal", diaInicio: 1 },
      pluggyItems: ["item-1"], pluggyItemNames: { "item-1": "Itaú" }, pluggyLastSync: "2026-11-20",
      pluggyAccs: {
        "acc-cc": { tipo: "BANK", incluir: true, configurado: true, nome: "Itaú" },
        "acc-poup": { tipo: "BANK", incluir: false, configurado: true },
        "acc-card": { tipo: "CREDIT", ccId: 20, configurado: true },
      },
      pluggyIgnored: { ign: {} },
    },
  };
  n.financas["sem-banco"] = { rev: 1, dados: { lancs: [], ccLancs: [] } };
  n.pluggy.accounts["item-1"] = [
    { id: "acc-cc", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", number: "12345-6", balance: 1500.5 },
    { id: "acc-poup", type: "BANK", subtype: "SAVINGS_ACCOUNT", name: "Poupança", number: "999", balance: 10 },
    { id: "acc-card", type: "CREDIT", subtype: "CREDIT_CARD", name: "Nubank", number: "4321",
      creditData: { creditLimit: 5000, availableCreditLimit: 3200, balanceCloseDate: "2026-12-10", balanceDueDate: "2026-12-17" } },
  ];
  n.pluggy.transactions["acc-cc"] = [
    { id: "novo", date: "2026-11-25T10:00:00Z", description: "PADARIA", amount: -12.5, category: "Food" },
    { id: "ja", date: "2026-11-20T10:00:00Z", description: "JA", amount: -10 },
    { id: "ign", date: "2026-11-19T10:00:00Z", description: "IGN", amount: -3 },
    { id: "velho", date: "2026-11-01T10:00:00Z", description: "VELHO", amount: -1 },
  ];
  n.pluggy.transactions["acc-poup"] = [{ id: "poup", date: "2026-11-25T10:00:00Z", description: "RENDIMENTO", amount: 1 }];
  n.pluggy.transactions["acc-card"] = [{ id: "cc1", date: "2026-11-24T10:00:00Z", description: "IFOOD", amount: 40, creditCardMetadata: null }];
  return n;
}

function pedido(segredo?: string, corpo: unknown = {}): Request {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (segredo !== undefined) h["x-cron-secret"] = segredo;
  return new Request("https://x/functions/v1/sync-agendada", { method: "POST", headers: h, body: JSON.stringify(corpo) });
}

Deno.test("sync-agendada: sem o segredo certo responde 401 e não toca em nada", async () => {
  const n = nuvemBase();
  const h = await carregarFuncao("sync-agendada", n, { SYNC_AGENDADA_SECRET: SEGREDO });
  assertEquals((await h(pedido())).status, 401);
  assertEquals((await h(pedido("errado"))).status, 401);
  assertEquals(n.chamadas.length, 0);
});

Deno.test("sync-agendada: grava só as novas das contas importáveis, guarda saldos e avança a marca", async () => {
  const n = nuvemBase();
  const h = await carregarFuncao("sync-agendada", n, { SYNC_AGENDADA_SECRET: SEGREDO });
  const r = await h(pedido(SEGREDO));
  assertEquals(r.status, 200);
  const corpo = await r.json();
  assertEquals(corpo.contas, 1, "só a conta com conexão");
  // janela = última sync (20/11) − 10 dias = 10/11 → "velho" (01/11) fica de fora; poupança não é importável
  assertEquals(n.pendentes.map((p) => p.pl_id).sort(), ["cc1", "novo"]);
  assert(n.pendentes.every((p) => p.criado_por === "nuvem" && p.user_id === U));
  assertEquals(n.pendentes.find((p) => p.pl_id === "novo")!.conta, { id: "acc-cc", type: "BANK", banco: "Itaú", plItemId: "item-1" });
  const est = n.bancoEstado[U];
  assertEquals(est.contas.map((c: any) => [c.id, c.balance, c.final]), [["acc-cc", 1500.5, "45-6"], ["acc-poup", 10, "999"], ["acc-card", undefined, "4321"]]);
  assertEquals(est.contas[2].availableCreditLimit, 3200);
  assertEquals(est.conexoes[0].status, "UPDATED");
  assertEquals(est.ultima_execucao.novas, 2);
  assert(!JSON.stringify(est).includes("password"), "nada de credencial");
  assertEquals(n.financas[U].dados.pluggyLastSync, corpo.hoje);
  assertEquals(n.financas[U].rev, 6);
  // 2ª execução no mesmo dia (18h): nada novo, não mexe no rev
  await h(pedido(SEGREDO));
  assertEquals(n.pendentes.length, 2);
  assertEquals(n.financas[U].rev, 6);
});

Deno.test("sync-agendada: conexão com erro é registrada e não avança a marca d'água", async () => {
  const n = nuvemBase();
  n.pluggy.items["item-1"] = { id: "item-1", status: "LOGIN_ERROR", connector: { name: "Itaú" }, error: { code: "INVALID_CREDENTIALS", message: "Senha expirada" } };
  const h = await carregarFuncao("sync-agendada", n, { SYNC_AGENDADA_SECRET: SEGREDO });
  await h(pedido(SEGREDO));
  assertEquals(n.bancoEstado[U].conexoes[0].erro, "Senha expirada");
  assertEquals(n.financas[U].dados.pluggyLastSync, "2026-11-20");
});

Deno.test("sync-agendada: o app gravando no meio (rev mudou) não é sobrescrito", async () => {
  const n = nuvemBase();
  const h = await carregarFuncao("sync-agendada", n, { SYNC_AGENDADA_SECRET: SEGREDO });
  // simula o app gravando entre a leitura e a escrita da marca: o 1º PATCH encontra outro rev
  const fetchOrig = globalThis.fetch;
  let primeira = true;
  globalThis.fetch = (async (i: any, init?: any) => {
    const req = i instanceof Request ? i : new Request(String(i), init);
    if (req.method === "PATCH" && req.url.includes("/financas") && primeira) {
      primeira = false;
      n.financas[U].dados.lancs.push({ id: 2, desc: "do app" });
      n.financas[U].rev++;
    }
    return fetchOrig(req);
  }) as typeof fetch;
  await h(pedido(SEGREDO));
  globalThis.fetch = fetchOrig;
  assertEquals(n.financas[U].dados.lancs.map((l: any) => l.desc), ["JA", "do app"], "gravação do app preservada");
  assertEquals(n.financas[U].rev, 7);
  assert(n.financas[U].dados.pluggyLastSync !== "2026-11-20", "marca avançou na 2ª tentativa");
});

Deno.test("sync-transactions: só aceita itemId da própria conta", async () => {
  const n = nuvemBase();
  n.usuarios["tok-u"] = U;
  n.usuarios["tok-outro"] = "outro";
  n.financas["outro"] = { rev: 1, dados: { pluggyItems: ["item-9"] } };
  const h = await carregarFuncao("sync-transactions", n);
  const chamar = (tok: string | null, itemId: string) => h(new Request("https://x/functions/v1/sync-transactions", {
    method: "POST", headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) },
    body: JSON.stringify({ itemId, accountsOnly: true }),
  }));
  assertEquals((await chamar(null, "item-1")).status, 401);
  assertEquals((await chamar("falso", "item-1")).status, 401);
  assertEquals((await chamar("tok-outro", "item-1")).status, 403, "item de outra conta");
  const ok = await chamar("tok-u", "item-1");
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).accounts.length, 3);
});
