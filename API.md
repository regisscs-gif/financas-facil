# API do FinançasFácil — v1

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
- Escopos (marcados na criação da chave): `ler` (todas as rotas de leitura, sempre), `classificar` (resolver a
  lista "a classificar") e `sugerir` (propor mudanças que o dono aceita ou recusa no app). `escrever` não existe
  ainda e não é dado a clientes automáticos.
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
| 404 | `rota_inexistente` / `nao_encontrado` / `sem_dados` | rota, cartão, item ou conta inexistente |
| 405 | `metodo_nao_permitido` | método não aceito na rota |
| 409 | `conflito` | os dados mudaram durante a gravação (app ou outra chamada) — **repita o pedido** (mesma Idempotency-Key) |
| 409 | `ja_resolvido` | o item da lista já foi resolvido (no app ou por outra chamada) — não repita |
| 422 | `parametro_invalido`, `json_invalido`, `categoria_invalida`, `fixo_invalido`, `fixo_ocupado`, `fixo_ja_pago`, `alvo_invalido`, `sem_mudanca`, `limite_sugestoes`, `idempotency_key_obrigatoria`, `idempotency_key_reutilizada` | pedido inválido para os dados atuais — corrigir antes de reenviar |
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
`{mk, fixos:[{gid, descricao, categoria, tipo, planejado, vencimento, diaInformado, situacao, pagoCom}]}`.
`vencimento` = o dia cadastrado no fixo, **dentro da janela do ciclo** (ciclo personalizado 23/10–24/11: dia 28 →
`2026-10-28`; dia maior que o mês = último dia). `diaInformado: false` = o fixo não tem dia no cadastro e o
`vencimento` usa o dia 1 só para ordenar — não use como data real. `situacao`:
`pago` (ligado a um débito importado; `pagoCom` = `{lancamentoId,data,valor,descricao}`), `pago_por_fora`,
`pago_provavel` (débito de mesma categoria e valor próximo, ainda não ligado), `pendente`, `removido_no_mes`.

### `GET /v1/lancamentos?de=&ate=&cat=&origem=conta|cartao&busca=&limite=&cursor=`
Conta e cartão juntos, mais recentes primeiro. Padrão de `de`/`ate` = ciclo atual. `busca` ignora acentos e
maiúsculas. Resposta `{de, ate, total, itens, proximo}`; cada item:
`{id, origem, data, descricao, valor, tipo, categoria, parcela}` +
conta: `{conta, fixoGid, importado}` (`parcela` = `{n,total,paga}`) · cartão: `{cartao, titular, fatura}`.
As linhas agregadas "Fatura do cartão" do app **não** aparecem (as compras já estão aqui).

### `GET /v1/cartoes`
`{cartoes:[{id, nome, limite, diaFechamento, diaVencimento, faturaAtual, banco}]}`. `faturaAtual` = o `mk` (texto `"YYYY-MM"`, não um objeto) da
fatura aberta hoje; `banco` = `{limite, disponivel, atualizadoEm}` lido do banco pela sincronização (ou `null`).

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
Para resolver, use `POST /v1/pendentes/{id}/resolver` (abaixo) com o `id` do item.

### `GET /v1/categorias`
`{receita:[{nome,emoji}], despesa:[{nome,emoji}]}`.

### `GET /v1/cofrinhos`
`{cofrinhos:[{id, nome, saldo}]}`.

### `GET /v1/familia?de=&ate=`
Gastos de cartão da família (a reembolsar) no período (padrão: ciclo atual):
`{de, ate, total, quantidade, porCartao:[{cartao,total}]}`.

## Gravações

Toda gravação (`POST`) **exige** o header `Idempotency-Key` (1–200 caracteres; use um UUID novo por operação e o
**mesmo** ao reenviar). A resposta fica guardada por 24 h: um reenvio idêntico recebe a mesma resposta, com o header
`Idempotent-Replay: true`, sem gravar de novo. A mesma chave com outro corpo dá `422 idempotency_key_reutilizada`.
Respostas `409 conflito` e `5xx` não são guardadas — reenvie com a mesma chave.

Tudo o que um cliente faz fica registrado com o nome da chave: o app mostra um aviso "🤖 Feito por smith: …", grava
no Log de atividade e marca os lançamentos criados com "🤖 smith".

### `POST /v1/pendentes/{id}/resolver` (escopo `classificar`)
Resolve um item de `GET /v1/pendentes` exatamente como o botão da tela: importa (conta ou cartão; compra parcelada
cria a série inteira), baixa o fixo no ciclo certo e aprende a regra para os próximos meses, ou ignora (o item não
volta nas próximas sincronizações).

```json
{ "acao": "importar" | "ignorar",
  "categoria": "Alimentação",            // opcional; deve existir (GET /v1/categorias). Padrão = sugestao.categoria
  "titular": "eu" | "familia",           // opcional, só cartão. Padrão = sugestao.titular
  "fixo": {"gid": 3, "mk": "2026-11"},   // opcional, só conta: o fixo que este débito/crédito pagou; null = nenhum
  "lembrar": true }                      // opcional (padrão true): aprende descrição → fixo/categoria
```

- `fixo` omitido mantém o vínculo **automático** da sugestão (regra aprendida ou valor exato — `confianca: "alta"`).
  Uma sugestão de fixo com `confianca: "media"` (valor próximo) **não** é aplicada sozinha: envie o `fixo` para
  aceitá-la. Com `fixo`, a categoria padrão passa a ser a do fixo.
- Resposta `200`: `{id, resolucao: "importado"|"ignorado", categoria, fixo: {gid,mk,descricao}|null, criados: ["c123"]}`
  (`criados` = ids públicos dos lançamentos novos; uma compra parcelada traz um por parcela).
- `409 ja_resolvido` se já foi resolvido; `404` se o id não está na lista.

### `POST /v1/sugestoes` (escopo `sugerir`)
Propõe uma mudança para o dono decidir no app (aviso "🤖 N sugestões" no painel). Nada muda até ele aceitar.

```json
{ "tipo": "recategorizar", "alvo": {"lancamento": "k21"}, "dados": {"categoria": "Lazer"}, "motivo": "Restaurante de fim de semana" }
{ "tipo": "nova_categoria", "dados": {"nome": "Pets", "tipo": "despesa"}, "motivo": "Ração aparece todo mês" }
{ "tipo": "outro", "dados": {}, "motivo": "O seguro do carro vence semana que vem" }
```

`motivo` é obrigatório (até 500 caracteres) e aparece para o dono. A sugestão é validada contra os dados atuais
(lançamento existe, categoria existe e é diferente da atual, categoria nova ainda não existe). Máximo de 100
sugestões abertas por chave. Resposta `201`: `{id, status: "aberta", criadoEm}`.

### `GET /v1/sugestoes?status=aberta|aceita|recusada|todas` (escopo `sugerir`)
As sugestões **desta chave**, mais novas primeiro: `{sugestoes:[{id, tipo, alvo, dados, motivo, status, criadoEm, resolvidoEm}]}`.
Para `recategorizar`, `dados` volta enriquecido com `categoriaAtual, descricao, data, valor` (no momento da sugestão).

## Exemplos

```bash
API=https://wnllrhszlantunpwozhv.supabase.co/functions/v1/api
curl -s -H "Authorization: Bearer $FF_CHAVE" $API/v1/ciclos/atual/resumo

curl -s -X POST -H "Authorization: Bearer $FF_CHAVE" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"acao":"importar","categoria":"Alimentação"}' \
  $API/v1/pendentes/<id>/resolver
```
