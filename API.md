# API do FinançasFácil — v1 (leitura)

Contrato do "balcão" por onde programas externos (ex.: o assistente Smith) consultam os dados de **uma** conta.
Implementação: Edge Function `supabase/functions/api/` (`index.ts` = autenticação e rotas, `v1.ts` = formato
público). Testes de contrato: `tests/api/api.test.ts`. Qualquer mudança incompatível nesta página exige uma `/v2/`;
a `/v1/` continua funcionando até os clientes migrarem.

## Acesso

```
Base:  https://wnllrhszlantunpwozhv.supabase.co/functions/v1/api
Header: Authorization: Bearer <chave>
```

- A **chave** é criada no app: Config → 🔑 Chaves da API → "Criar chave". Ela aparece **uma única vez**; o
  servidor guarda só o SHA-256. Formato `ff_` + 64 caracteres hexadecimais.
- Cada chave pertence a uma conta e só enxerga essa conta (não existe parâmetro "de qual usuário").
- Revogar (no mesmo cartão) corta o acesso no pedido seguinte. O cartão mostra o último uso.
- Escopos: `ler` (todas as rotas abaixo). `sugerir` e `classificar` chegam na etapa 6; `escrever` não é dado a
  clientes automáticos.
- Limite: **60 pedidos por minuto por chave** → acima disso `429` com `Retry-After: 60`.
- Leituras nunca alteram dados. O servidor aplica as migrações e recalcula as faturas em memória antes de responder,
  então a API vê os mesmos números que o app.

## Convenções

- **Valores em centavos** (inteiro). `R$ 12,50` → `1250`. Despesas são positivas; o sentido vem de `tipo`.
- **Datas** `YYYY-MM-DD`, no fuso `America/Sao_Paulo`. Instantes (ex.: `atualizadoEm`) em ISO-8601 UTC.
- **Ciclo** `{mk}` = `YYYY-MM` (o mês a que o ciclo financeiro pertence) ou `atual`. O ciclo pode não coincidir com o
  mês do calendário (ex.: 23/10 a 24/11 = ciclo `2026-11`); use `GET /v1/ciclos/{mk}` para os limites.
- **Paginação** (`/v1/lancamentos`): `limite` (1–200, padrão 50) e `cursor` (o valor de `proximo` da resposta
  anterior; `null` = acabou).
- **Família**: compras de cartão com `titular: "familia"` são reembolsáveis e **nunca** entram nas despesas do
  usuário (resumo, categorias, `totalEu`); aparecem separadas (`totalFamilia`, `/v1/familia`).
- Ids públicos são opacos: `c<n>` lançamento de conta, `k<n>` compra de cartão, `a<n>`/`p<n>` série de parcelas.
  Nenhuma resposta traz ids da Pluggy, credenciais ou números completos de conta (só os 4 últimos dígitos).

## Erros

Sempre JSON `{"erro": "<codigo>", "mensagem": "<texto para humanos>"}`:

| HTTP | `erro` | Quando |
|---|---|---|
| 401 | `nao_autorizado` | sem chave, chave inválida ou revogada |
| 403 | `escopo_insuficiente` | a chave não tem o escopo da rota |
| 404 | `rota_inexistente` / `nao_encontrado` / `sem_dados` | rota, cartão ou conta inexistente |
| 405 | `metodo_nao_permitido` | método diferente de GET numa rota de leitura |
| 422 | `parametro_invalido` | ciclo, data, `limite`, `cursor`, `tipo`, `origem` ou `status` fora do formato |
| 429 | `limite_excedido` | mais de 60 pedidos no minuto |
| 500 | `erro_interno` | falha do servidor (detalhe só no log) |

## Rotas (escopo `ler`)

### `GET /v1/status`
Saúde: `{api:"v1", app, schemaVersion, hoje, cicloAtual, ultimaSincronizacao, sincronizacaoNuvem,
conexoes:[{nome,status,ok,erro}], conexaoComProblema, pendentes}`. `conexaoComProblema: true` = alguma conexão com o
banco precisa de atenção (senha expirada, consentimento vencido) — o usuário resolve no app. `pendentes` = quantas
transações esperam classificação.

### `GET /v1/ciclos/{mk}`
`{mk, rotulo:"Novembro/2026", inicio, fim, atual}`.

### `GET /v1/ciclos/{mk}/resumo`
Os limites do ciclo + `receitas, despesas, fixos, parcelas, variaveis, cartao, livre` (centavos). `fixos..livre`
são as faixas do gráfico "Comprometimento da renda": fixo pago conta pelo valor real, senão pelo planejado.

### `GET /v1/ciclos/{mk}/categorias?tipo=e|r`
Gasto (`e`, padrão) ou receita (`r`) por categoria no ciclo, conta + cartão (só `eu`):
`{mk, tipo, categorias:[{categoria, emoji, total, quantidade, media12}]}`, maior total primeiro. `media12` = média
dos 12 ciclos que terminam em `{mk}`.

### `GET /v1/ciclos/{mk}/fixos`
`{mk, fixos:[{gid, descricao, categoria, tipo, planejado, vencimento, situacao, pagoCom}]}`. `situacao`:
`pago` (ligado a um débito importado; `pagoCom` = `{lancamentoId,data,valor,descricao}`), `pago_por_fora`,
`pago_provavel` (débito de mesma categoria e valor próximo, ainda não ligado), `pendente`, `removido_no_mes`.

### `GET /v1/lancamentos?de=&ate=&cat=&origem=conta|cartao&busca=&limite=&cursor=`
Conta e cartão juntos, mais recentes primeiro. Padrão de `de`/`ate` = ciclo atual. `busca` ignora acentos e
maiúsculas. Resposta `{de, ate, total, itens, proximo}`; cada item:
`{id, origem, data, descricao, valor, tipo, categoria, parcela}` +
conta: `{conta, fixoGid, importado}` (`parcela` = `{n,total,paga}`) · cartão: `{cartao, titular, fatura}`.
As linhas agregadas "Fatura do cartão" do app **não** aparecem (as compras já estão aqui).

### `GET /v1/cartoes`
`{cartoes:[{id, nome, limite, diaFechamento, diaVencimento, faturaAtual, banco}]}`. `faturaAtual` = `{mk}` da fatura
aberta hoje; `banco` = `{limite, disponivel, atualizadoEm}` lido do banco pela sincronização (ou `null`).

### `GET /v1/cartoes/{id}/faturas/{mk}`
`{cartao:{id,nome}, mk, janela:{inicio,fim}, fechamento, vencimento, totalEu, totalFamilia,
compras:[{id,data,descricao,valor,categoria,titular,parcela}]}`.

### `GET /v1/parcelas?status=abertas|todas`
Séries parceladas (conta e cartão): `{id, origem, descricao, categoria, parcelas, pagas, restantes, valorParcela,
total, termina}` (+ `cartao`, `titular` no cartão), ordenadas por `termina`.

### `GET /v1/contas`
Saldos e limites vindos do banco na última sincronização na nuvem (06:00/18:00):
`{atualizadoEm, contas:[{banco, nome, tipo:"conta"|"cartao", final, saldo, limite, disponivel, fechamento, vencimento}]}`.

### `GET /v1/pendentes`
Transações do banco esperando classificação, com a sugestão do app:
`{total, itens:[{id, data, descricao, valor, tipo, origem, conta, cartao, parcelas, sugestao}], ancoras}`.
`sugestao` = `{importar, categoria, titular, fixo:{gid,mk,descricao}|null, possivelDuplicata, confianca:"alta"|"media"|"baixa", motivo}`.
`ancoras` = sugestões de início de ciclo (salário caiu em outro dia): `{ciclo, inicio, regra, descricao, valor}`.
Classificar pela API é a etapa 6 (`POST /v1/pendentes/{id}/resolver`); por enquanto só o app resolve.

### `GET /v1/categorias`
`{receita:[{nome,emoji}], despesa:[{nome,emoji}]}`.

### `GET /v1/cofrinhos`
`{cofrinhos:[{id, nome, saldo}]}`.

### `GET /v1/familia?de=&ate=`
Gastos de cartão da família (a reembolsar) no período (padrão: ciclo atual):
`{de, ate, total, quantidade, porCartao:[{cartao,total}]}`.

## Exemplo

```bash
curl -s -H "Authorization: Bearer $FF_CHAVE" \
  https://wnllrhszlantunpwozhv.supabase.co/functions/v1/api/v1/ciclos/atual/resumo
```
