# Roteiro de reestruturação do FinançasFácil

Escrito em 30/11/2026, a partir da versão v133. Serve de guia para as sessões de reestruturação do app. A integração com
o Smith (o assistente pessoal do Regis, um robô que roda 24 h num servidor de casa) **só começa quando este roteiro
estiver concluído**.

> **Repositório público:** este arquivo não pode ter senhas, tokens, endereços internos nem dados financeiros reais.

---

## Parte 1: o resumo (para o Regis)

### Por que reestruturar
Hoje o app é **um arquivo só** (`index.html`, ~4.500 linhas). Toda a inteligência dele (ciclo, contas fixas, faturas,
parcelas, duplicadas, categorias) mora **dentro da tela que roda no navegador**. Na nuvem ficam só os dados, num
"pacotão" único. Com isso:

- quem não é a tela do app (um robô, um script, outro app) não consegue usar essas regras e teria que **copiá-las**. A
  cópia fica desatualizada na primeira mudança que você fizer;
- o banco (Pluggy) só é lido **quando você abre o app**, e a triagem das compras novas existe só enquanto a tela está
  aberta;
- para entrar, é preciso o login do Google, que um robô não consegue fazer.

### O que muda
O app passa a ter três partes bem separadas:

1. **O cérebro**: todas as regras, num conjunto de arquivos sem nada de tela. A tela do app e a nuvem usam o **mesmo**
   cérebro.
2. **A tela**: o que você vê no celular e no computador. Ela só mostra e pergunta; quem decide é o cérebro.
3. **O balcão** (uma "API"): uma porta na nuvem com perguntas e pedidos fixos e documentados, como "o que falta pagar
   este mês?" ou "classifique esta compra como Mercado". O Smith só fala com o balcão. Cada visitante tem a sua
   **chave**, e cada chave tem o que pode e o que não pode fazer.

Além disso, **a leitura do banco passa para a nuvem** e roda sozinha todo dia. As compras novas ficam numa lista de
"a classificar" guardada na nuvem, que tanto você (no app) quanto o Smith (no Telegram) podem resolver.

### O que você ganha, mesmo sem o Smith
- O app fica mais fácil de mudar: cada regra fica num lugar só e tem teste próprio, rápido.
- As compras do banco chegam sozinhas. Você abre o app e elas já estão lá esperando a classificação.
- Qualquer integração futura (a Carla, uma planilha, outro robô) usa o mesmo balcão.

### A regra de ouro depois da reestruturação
Você muda **à vontade** a tela e o cérebro. **O balcão só cresce, nunca quebra.** Se uma resposta do balcão precisar
mudar, cria-se uma versão nova dele (v2) e a antiga continua funcionando até o Smith migrar. Testes automáticos do
balcão rodam antes de cada publicação; se uma mudança sua quebrar o balcão, a publicação **para** e avisa.

---

## Parte 2: o que o Smith precisa (requisitos para a API)

Esta é a lista que define o "pronto". Os nomes de rotas são sugestões; o importante é o contrato.

### 2.1 Quem é o Smith, do ponto de vista técnico
- Um processo Python num Raspberry Pi 3 (1 GB de RAM) em rede doméstica com WiFi instável (quedas de segundos).
- Não tem navegador nem pessoa na frente: **não consegue fazer login Google/OAuth interativo**.
- Faz chamadas HTTPS simples (JSON), algumas vezes por dia, mais consultas sob demanda quando o Regis pergunta.
- Atua **em nome de uma conta só** (a do Regis). Acesso à conta da Carla só se ela quiser, com chave separada.

### 2.2 Autenticação: chave de cliente
- Tabela nova `api_clientes`: `id`, `user_id` (dono dos dados), `nome` ("smith"), `token_hash` (SHA-256; o token em
  claro só aparece uma vez, na criação), `escopos` (lista), `criado_em`, `ultimo_uso`, `revogado_em`.
- A Edge Function do balcão lê o header `Authorization: Bearer <token>`, confere o hash e fixa o `user_id`. Toda
  consulta e gravação fica presa a esse `user_id`. Não existe parâmetro "de qual usuário".
- A `service_role` fica **só** nos secrets do Supabase, usada pela Edge Function. Nunca sai de lá.
- Escopos sugeridos:
  - `ler`: consultas;
  - `sugerir`: grava sugestões que esperam confirmação no app;
  - `classificar`: resolve itens da lista "a classificar";
  - `escrever`: comandos que alteram lançamentos diretamente. O Smith **não** recebe este escopo no começo.
- Revogar = preencher `revogado_em`. Um cartão na tela de Config lista as chaves, o último uso, e tem o botão revogar.

### 2.3 Leituras que o Smith precisa
Todas respeitando as regras que já existem no app (ciclo com dia útil e âncoras, `titular==='eu'`, "realizado
quando existe, senão planejado", sem dupla contagem).

| Pergunta | Rota sugerida | Observações |
|---|---|---|
| Resumo do ciclo atual ou de um ciclo dado | `GET /v1/ciclos/{mk}/resumo` | receitas, despesas, fixos, parcelas, variáveis, cartão, livre (o mesmo que o gráfico de comprometimento) |
| Limites do ciclo | `GET /v1/ciclos/{mk}` | data de início e fim (de `getCicloStr`) |
| Gastos por categoria | `GET /v1/ciclos/{mk}/categorias` | só `eu`; com a média dos últimos 12 ciclos |
| Lançamentos com filtro | `GET /v1/lancamentos?de=&ate=&cat=&origem=&busca=` | paginado; conta e cartão juntos, com `origem` |
| Contas fixas do mês e situação | `GET /v1/ciclos/{mk}/fixos` | cada fixo: valor planejado, se já foi pago (e por qual lançamento), vencimento |
| Faturas dos cartões | `GET /v1/cartoes` e `GET /v1/cartoes/{id}/faturas/{mk}` | total `eu`, total `fam`, janela, data de fechamento e vencimento |
| Parcelas em aberto | `GET /v1/parcelas?status=abertas` | por série: total, pagas, restantes, valor por mês, quando termina |
| Saldos e limites do banco | `GET /v1/contas` | saldo das contas e situação dos cartões vindos da Pluggy, com a data da última leitura |
| Lista "a classificar" | `GET /v1/pendentes` | ver 2.5 |
| Categorias | `GET /v1/categorias` | listas de receita e despesa, com emoji |
| Cofrinhos | `GET /v1/cofrinhos` | saldo calculado |
| Total "Família, a reembolsar" | `GET /v1/familia?de=&ate=` | soma do que é `fam` |
| Saúde | `GET /v1/status` | versão da API, versão do app, data da última sincronização com o banco, se há conexão com problema |

### 2.4 Gravações que o Smith precisa (por fases)
1. **Classificar pendentes** (escopo `classificar`): `POST /v1/pendentes/{id}/resolver` com
   `{acao: "importar"|"ignorar", cat?, titular?, fixo?: {gid, mk}, lembrar?: bool}`. É a mesma decisão que hoje é tomada
   na prévia da sincronização (`mostrarPreviewSync`/`confirmarMergeSync`), executada **pelo cérebro na nuvem**: grava
   o lançamento, faz a supressão do fixo no ciclo certo, aprende a regra (`syncRegrasCat`/`syncRegrasFixo`) e chama
   `syncFaturas`.
2. **Sugestões** (escopo `sugerir`): `POST /v1/sugestoes` com `{tipo, alvo, dados, motivo}`. O app mostra as sugestões
   e o Regis aceita ou recusa. Serve para tudo que o Smith não deve fazer sozinho (recategorizar algo antigo, criar
   uma conta fixa nova etc.).
3. **Lançamento manual** (escopo `escrever`, mais para frente): `POST /v1/lancamentos` para "gastei 50 na padaria" dito
   no Telegram.

### 2.5 A lista "a classificar" (o ponto central)
Hoje a triagem é um estado da tela: a prévia é montada no navegador, e se a tela fecha, ela some. Para o Smith, ela
precisa ser **dado persistido**:

- Cada transação nova da Pluggy vira um item pendente com `id` estável (o `plId`), `data`, `descricao`, `valor`
  (centavos), `conta`/`cartao`, `parcela` (n/t, se houver), e a **sugestão do cérebro**: `cat`, `titular`, `fixo`
  sugerido, `possivelDuplicata` (com o registro parecido) e `confianca` + `motivo` ("regra aprendida", "valor exato do
  fixo Claro", "parecida com…").
- Itens que o cérebro resolve com segurança (regra aprendida + confiança alta) podem entrar direto, **se o Regis ligar
  essa opção** no app. O resto espera.
- O app mostra a mesma lista (substituindo a prévia de hoje). Resolver no app ou pelo Smith dá o mesmo resultado.
- Ignorados continuam indo para `pluggyIgnored`. A marca d'água (`pluggyLastSync`) avança quando o item entra na lista,
  não quando é resolvido, porque agora a lista é persistente.

### 2.6 Regras do contrato (não funcionais)
- **Versão na URL** (`/v1/`). Mudança incompatível = `/v2/`, e a `/v1/` continua até o Smith migrar.
- **Datas** como texto `YYYY-MM-DD` (fuso `America/Sao_Paulo`). **Valores em centavos** (inteiro), nunca número com
  vírgula. `mk` (ciclo) no formato que o app já usa.
- **Respostas pequenas**: filtros e paginação (`limite`, `cursor`). O Smith nunca baixa o pacotão inteiro.
- **Erros** com JSON padrão `{erro: "codigo", mensagem: "..."}` e status HTTP certo (401, 403, 404, 409, 422).
- **Gravações com `Idempotency-Key`**: o WiFi do Pi cai e o Smith reenvia; o mesmo pedido duas vezes não pode gravar
  duas vezes. Guardar a chave e a resposta por 24 h.
- **Concorrência**: toda gravação respeita o `rev` (como `salvarNuvem` faz hoje). Se mudou no meio, responde `409` e o
  Smith tenta de novo. O app aberto percebe a mudança como já faz hoje (`verificarNuvem`).
- **Autoria**: toda alteração registra quem fez (`app`, `smith`, `script`) num log que o app mostra (generalizar o
  `db.ajustesExternos`). O histórico `financas_hist` continua valendo para desfazer.
- **Documentação viva**: `API.md` no repo com cada rota, exemplos de pedido e resposta, e o que cada campo significa.
  Mudou o contrato, muda o `API.md` no mesmo commit.

---

## Parte 3: a arquitetura-alvo (para a sessão de implementação)

### 3.1 Cérebro: `core/`
- Módulos ES puros (`export function ...`), **sem DOM, sem variáveis globais, sem `fetch`**. Cada função recebe o
  `db` (e a data de "hoje", quando precisa) por parâmetro e devolve resultado ou um `db` alterado.
- Rodam sem build em três lugares: no navegador (`<script type="module">`), no Deno (Edge Functions) e no Node (testes
  rápidos).
- Divisão sugerida, seguindo os banners atuais do `index.html`:
  - `core/datas.js`: `avanca`, `mesKey`, feriados (`feriadosBR`), dia útil;
  - `core/ciclo.js`: `getCicloStr`, `pertenceCiclo`, `cicloMesKey`, âncoras;
  - `core/fixos.js`: versões, `fixosVigentes`, ocorrências, supressão;
  - `core/cartoes.js`: `periodoFatura`, `gastosCC`, `totalFaturaEu`, `syncFaturas`, `fatMk`;
  - `core/parcelas.js`: séries, `ccParcKey`, `matchParcelaPendente`;
  - `core/importacao.js`: `buildSyncCandidates`, dedup (`plId`, `syncDVKey`, `ccParcKey`), `autoVincularSync`,
    `regraKey`, regras aprendidas, e a aplicação de uma decisão (o miolo de `confirmarMergeSync`);
  - `core/resumos.js`: comprometimento (`renderProj` sem a parte de tela), evolução (`evoRegistros`), totais por
    categoria;
  - `core/categorias.js`: `reescreverCat`, `contarCatUso`;
  - `core/migracoes.js`: as migrações com flag `db.mig*` e um `schemaVersion` novo;
  - `core/comandos.js`: **toda alteração passa por um comando com nome** (`importarPendente`, `ignorarPendente`,
    `recategorizar`, `criarLancamento`…). Valida, aplica, garante os invariantes (ex.: `syncFaturas` depois de mexer em
    cartão) e devolve o que mudou. A tela e a API chamam os mesmos comandos.
- Os 18 invariantes do `CLAUDE.md` passam a ser responsabilidade do `core/`, com teste próprio cada um.

### 3.2 Dados
- **Recomendado agora:** manter o pacotão JSON em `financas.dados` (o `rev`, o histórico e o `tools/dados.py` já
  funcionam), mas com **`schemaVersion`** e o formato documentado em `core/` (JSDoc ou um `SCHEMA.md`).
- Tabelas novas, fora do pacotão, para o que é de várias origens ou cresce sozinho:
  - `pendentes`: a lista "a classificar" (2.5);
  - `sugestoes`;
  - `api_clientes`;
  - `api_idempotencia`;
  - `log_alteracoes` (autoria).
  Todas com RLS por `user_id`.
- **Decisão para depois (não fazer agora):** quebrar o pacotão em tabelas (lançamentos, fixos, cartões…). Facilita
  consultas, mas é a mudança mais arriscada de todas. Só vale se o pacotão ficar lento ou grande demais.

### 3.3 Sincronização do banco na nuvem
- Mover a busca da Pluggy (`sincronizarBanco` + `buildSyncCandidates`) para uma Edge Function agendada
  (`pg_cron` + `pg_net`, ou o agendador do Supabase), uma vez por dia por usuário com conexão, depois do horário em que
  a Pluggy atualiza.
- Ela grava os itens novos em `pendentes`, já com a sugestão do cérebro. Também guarda o retrato das contas e cartões
  (saldo, limite, fatura aberta) para a rota `GET /v1/contas`.
- O botão "Sincronizar" do app continua, chamando a mesma função na hora.
- Conexões com erro na Pluggy (senha expirada, consentimento vencido) viram um aviso em `GET /v1/status`.

### 3.4 Balcão: Edge Function `api`
- Uma função só (`supabase/functions/api/`) com roteador simples por caminho. Usa o `core/`, lê e grava com a
  `service_role` presa ao `user_id` da chave.
- Gravação no pacotão: lê `dados,rev` → aplica o comando do `core/` → `update ... where rev = <rev lido>`. Se 0
  linhas foram alteradas, responde `409`.
- **A verificar no início:** se o `supabase functions deploy` empacota imports de fora de `supabase/functions/` (ex.:
  `../../../core/ciclo.js`). Se não empacotar, a alternativa é manter o `core/` dentro de
  `supabase/functions/_shared/core/` e publicar uma cópia no site pelo workflow do GitHub Pages. O site precisa
  enxergar o `core/`, e hoje `supabase/` fica fora da publicação.

### 3.5 Testes
- **Testes do cérebro** (`tests/core/`, Node puro ou Deno, segundos): um arquivo por módulo, cobrindo os invariantes e
  os casos que hoje só o E2E pega.
- **Testes de contrato do balcão** (`tests/api/`): sobem a função localmente (`supabase functions serve` ou Deno
  direto) com dados de exemplo (`fixtures.py` convertido) e conferem cada rota do `API.md`: formato, centavos, datas,
  401 sem chave, 403 sem escopo, 409 em conflito, idempotência.
- **E2E atual** (`tests/run.py`) continua como rede de segurança da tela. Nenhum teste existente pode ser apagado
  para ficar verde.
- O workflow do GitHub roda os três antes de publicar. Função e site são publicados juntos, ou a função antes.

---

## Parte 4: ordem de trabalho

Cada etapa termina com o app publicado, funcionando e com testes verdes. Pode parar entre etapas por quanto tempo
quiser.

| # | Etapa | Resultado | Pronto quando |
|---|---|---|---|
| 0 | **Preparar** | Aposentar o `lab.html` (estava previsto), para não manter duas cópias durante a mudança. Criar `schemaVersion`. | Só existe `index.html`; E2E verde |
| 1 | **Cérebro: base** | `core/datas`, `ciclo`, `fixos`, `cartoes`, `parcelas`, `resumos`; a tela passa a importar deles | Telas idênticas; testes de `core/` cobrindo invariantes 1, 2, 5, 8, 16, 18 |
| 2 | **Cérebro: importação** | `core/importacao`, `categorias`, `migracoes`, `comandos`; a prévia de sync usa os comandos | Importação idêntica à de hoje; testes de dedup, parcelas, fixos, regras |
| 3 | **Lista "a classificar" na nuvem** | Tabela `pendentes`; a prévia de sync vira uma tela que lê e resolve pendentes | Fechar o app no meio da triagem não perde nada |
| 4 | **Banco na nuvem** | Sync agendada diária grava em `pendentes` e guarda saldos e limites | Abrir o app de manhã já mostra as compras do dia anterior |
| 5 | **Balcão: leitura** | `api` com chaves, escopo `ler`, rotas de 2.3, `API.md`, testes de contrato | Chave criada pela tela de Config; `curl` com a chave responde; sem chave dá 401 |
| 6 | **Balcão: gravação** | `classificar` e `sugerir`, idempotência, log de autoria, tela de sugestões no app | Resolver um pendente pela API aparece no app com "feito por: smith" |
| 7 | *(opcional)* **Carla** | Chave própria da Carla, se ela quiser | — |

**A integração com o Smith pode começar depois da etapa 5** (só leitura: avisos e perguntas). A classificação pelo
Telegram começa depois da etapa 6.

---

## Parte 5: regras para o dia a dia depois da reestruturação

1. Regra nova ou alterada vai para o `core/`, com teste. A tela só chama.
2. Mudou o que o balcão responde? Se for **acrescentar** campo ou rota, pode mudar, desde que atualize o `API.md`. Se for
   **mudar ou remover** algo, cria `/v2/` e mantém a `/v1/`.
3. Mudou o formato do pacotão? Sobe o `schemaVersion` e escreve a migração em `core/migracoes.js`. A API sempre lê
   pela versão migrada.
4. O `CLAUDE.md` do app ganha uma seção **"Clientes externos da API"** dizendo que o Smith usa a `/v1/`, com quais
   rotas e escopos. Assim qualquer sessão futura sabe o que não pode quebrar.

## Parte 6: segurança

- O repositório continua público: chaves e tokens só nos secrets do Supabase; o token do Smith fica guardado no
  servidor do Smith, nunca no repositório.
- A chave do Smith tem os escopos mínimos (`ler`, depois `classificar` e `sugerir`). Ela nunca recebe `escrever`
  sem decisão explícita do Regis.
- Chave revogável pela tela do app; `ultimo_uso` visível.
- O balcão nunca devolve credenciais da Pluggy, ids de conexão nem tokens; só dados financeiros do próprio dono.
- Limite de pedidos por chave (ex.: 60 por minuto), para que um robô com defeito não derrube nada.

## Parte 7: decisões em aberto para o Regis

1. Aposentar o `lab.html` na etapa 0? (Recomendado: sim.)
2. Itens com regra aprendida e confiança alta entram sozinhos, ou tudo passa pela lista? (Pode ser um interruptor no
   app, desligado no começo.)
3. Horário da sincronização diária com o banco.
4. A Carla vai querer o balcão para ela? (Só afeta a etapa 7.)
