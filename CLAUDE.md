# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**FinançasFácil** — responsive personal finance PWA (mobile-first, also works on desktop). No build step, no framework, no package manager. UI language is Portuguese (pt-BR).

Deployed at: `https://regisscs-gif.github.io/financas-facil` (GitHub Pages, repo is **public**).

Two users with separate Supabase accounts: **Régis** (Itaú + Nubank) and **Carla** (Santander). Features must work for both banks.

### Repository layout
- **`index.html`** — the **production** app (single-file). As of **v101** it includes the promoted **Pluggy / Open Finance** integration (previously built in `lab.html`).
- **`lab.html`** was retired in **v134** (REESTRUTURACAO.md, etapa 0) together with its table `financas_lab`. Risky changes are now protected by the E2E suite, the cloud `rev` + `financas_hist`, and the `core/` unit tests as they arrive.
- **`core/`** — the rules ("cérebro", v135+, REESTRUTURACAO.md): pure ES modules with no DOM/`fetch`/globals, shared by the app, the future Edge Functions (Deno) and the Node unit tests. See *core/ — shared rules* below.
- **`sw.js`** — service worker. Network-first for the shell, `skipWaiting`+`clients.claim` on update. The `index.html` `controllerchange` listener reloads **only if a controller already existed at page load** (`hadController` guard, v111) — reloading on the first `clients.claim` was what made the app blink/reload ~1-2s after every open.
- **`.github/workflows/pages.yml`** — GitHub Actions workflow that deploys the repo root to GitHub Pages. Replaced the legacy Pages builder (see Versioning & Deploy).
- **`supabase/functions/{connect-token,sync-transactions,sync-agendada,api}/`** — Deno Edge Functions that hold the Pluggy secrets; shared code in `supabase/functions/_shared/` (`pluggy.ts`, `rest.ts`, and `core/` — a **generated, gitignored copy** of the repo-root `core/`, made by `tools/funcoes.sh`).
- **`pluggy/*.js`** — local Node scripts to test Pluggy without the browser (read `pluggy/.env`, gitignored).
- **`API.md`** — public contract of the API (v1: reads + classificar/sugerir writes) for external clients.
- **`manifest.json`, `icon-*`** — PWA assets. **`DOCUMENTACAO.md`** — long-form pt-BR product doc.

## Running / Testing

**E2E regression suite — run before EVERY production commit** (and after any change to `index.html`):

```bash
python3 tests/run.py            # whole suite (~2 min); exit code 1 on any failure
python3 tests/run.py -k pluggy  # only tests whose name contains the text
python3 tests/run.py --headed -x  # watch the browser, stop at first failure
```

`tests/` (Python Playwright + openpyxl, both already installed) drives `index.html` in a mobile-viewport Chromium as a user would (taps, typing, file chooser) and checks both the screen and what was PATCHed to Supabase. Nothing real is touched: `harness.py` injects a fake Supabase session, serves the `financas` row from `fixtures.py` and captures saves, stubs the Edge Functions and the Pluggy Connect SDK, freezes the clock at 26/11/2026 12:00 (America/Sao_Paulo) and blocks the service worker. CDN libs are cached in `tests/.cache/` (gitignored; failure screenshots land there too). Any JS error on the page fails the test. Coverage follows this document: shell/nav/login/logout, save debounce + guard, z-index, escHtml, dashboard totals and `'fam'` exclusion, desktop layout, lançamentos (avulso/parcelado/edit/delete/fatura drill-down/conta chips), fixos (versioning, encerrar, ocorrência), parcelas, cartões (window, Eu/Família, parcelas, 2-card limit, delete, resumo família), extrato import (Itaú CSV/XLSX, Santander XLSX, dedup, soft-dup, fixo suppression + `subGid`, parcela absorption, cycle-keyed suppression), fatura import (CSV, XLSX, Santander PDF, Itaú 2-column PDF, conferência), Pluggy (connect, config, sync preview/merge/rules/ignored/watermark/buffer/remove), Evolução (+ correção de lançamento), dashboard detail, Config (custom cycle + business day + anchors, categories, cofrinhos, log, backup), migrations. **CI gate:** `pages.yml` runs the suite in a `test` job (`ubuntu-latest`, Playwright pinned to the same version as local — currently 1.65.2; bump both together) and `deploy` has `needs: test` — a red test blocks the deploy (failure screenshots are uploaded as the `test-failures` artifact; `gh run view <id>` to inspect). The `tests/` folder is excluded from the published site. **When adding a feature or fixing a bug, add/adjust a test in `tests/test_app.py`.** A failing test is a finding: fix the app (or, if the spec changed, the test) — never delete a test to get green.


`tests/run.py` first runs the **`core/` unit tests** (`tests/core/*.test.js`, `node --test`, ~1s) twice — `TZ=America/Sao_Paulo` and `TZ=UTC` (the Edge Functions run in UTC) — then the E2E suite (`--core` runs only the unit tests; `-k` skips them). New/changed rule in `core/` ⇒ add a unit test there; mark tests that cover a numbered invariant with `inv N`.

No dev server for production. Validate JS syntax before **every** commit:

```bash
node -e "var fs=require('fs'),src=fs.readFileSync('index.html','utf8'),b=src.split('<script>')[1].split('</script>')[0];try{new Function(b);console.log('✓ ok');}catch(e){console.error(e.message);process.exit(1);}"
```

**Local serving:** Pages serves with `Cache-Control: max-age=600` (10-min CDN cache), so the live URL can take ~10 min to update. `index.html` uses a FIXED `redirectTo` (the Pages URL), so localhost Google login does not round-trip — validate changes with the E2E suite, the headless smoke check below (`python3 -m http.server 8000` in the repo root) and/or on the deployed URL (`?cb=$(date +%s)` to bust CDN cache).

**Headless smoke check (no login needed)** — catches load-time JS errors and confirms the app shell renders after a `cp`/refactor. Serve locally, then:

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless --disable-gpu --enable-logging=stderr --v=1 --virtual-time-budget=6000 \
  --dump-dom http://localhost:8000/index.html 2>/tmp/c.log >/tmp/dom.html
grep -iE "uncaught|is not defined|is not a function|referenceerror|typeerror" /tmp/c.log \
  | grep -viE "ServiceWorker|financas-facil/sw.js|manifest"   # the SW/manifest 404s are local-only (Pages path prefix)
```

A cross-reference sanity check (every inline `on*` handler maps to a defined function; every `getElementById` id exists) also catches dangling references after edits.

**Edge Functions — always through `tools/funcoes.sh`** (Supabase CLI; no Docker; Deno installed via Homebrew):

```bash
tools/funcoes.sh check                 # copies core/ → supabase/functions/_shared/core/ and deno-checks every function
tools/funcoes.sh deploy sync-agendada  # check + deploy (sync-agendada/api get --no-verify-jwt: they authenticate themselves)
tools/funcoes.sh segredo               # (re)generates the scheduler secret: function secret SYNC_AGENDADA_SECRET + Vault 'sync_agendada_secret'
supabase secrets set --env-file supabase/.env   # PLUGGY_CLIENT_ID / PLUGGY_CLIENT_SECRET
```

Never `supabase functions deploy` directly: the `core/` copy would be missing or stale. **Function tests** (`tests/api/*.test.ts`, `deno test`) run inside `tests/run.py` (and CI, via `denoland/setup-deno`): `tests/api/mock.ts` replaces global `fetch` with a fake PostgREST/Auth + Pluggy (`Nuvem`) and captures the handler the function registers in `Deno.serve` (`carregarFuncao`) — no network, no server. Edge Functions are deployed by hand (not by the Pages workflow): deploy a function **before** pushing an app version that depends on it.

**Local Pluggy tests** (no browser; read creds from `pluggy/.env`): `node pluggy/test-connection.js` (creds ok), `node pluggy/sandbox-test.js` (create a sandbox item + inspect real account/transaction shapes), `node pluggy/merge-test.js` (candidate/dedup logic).

## Versioning & Deploy

- **Production (`index.html`):** bump `APP_VERSION` in `index.html` **and** `CACHE` in `sw.js` together on every production commit (must match, e.g. `'v111'` / `'ff-v111'`). Commit format `feat(vN):` / `fix(vN):`. Push to `main` → the GitHub Actions workflow runs the E2E suite (~3-4 min) and only then deploys.
- **Deploy is via GitHub Actions**, not the legacy Pages builder (`build_type: workflow`). The legacy builder hung at dispatch (`duration: 0`, "building" for >1h) and stopped publishing — do NOT diagnose deploys with `gh api .../pages/builds`. Instead: `gh run list --workflow=pages.yml` and `gh run view <id>`. Confirm live: `curl -s "https://regisscs-gif.github.io/financas-facil/index.html?cb=$(date +%s)" | grep APP_VERSION`. Pages CDN cache is ~10min (`max-age=600`) — use `?cb=`/`?v=N` to bust.
- **`schemaVersion` (v134):** `db.schemaVersion` records the format of the `dados` blob (`SCHEMA_VERSION` in `index.html`). `migrarDados()` stamps it; a format change bumps it and adds the migration. If the cloud row has a **higher** `schemaVersion` than the app knows (old app cached on some device), `carregarDados` loads it **read-only** (`dadosMaisNovos`, `dadosCarregados=false` → `salvarNuvem` refuses) and toasts to reopen. Never put `schemaVersion` in the default `db` (it would mask unmigrated rows on `Object.assign`).
- Docs-only commits (this file) do not bump any version.

## Architecture

### Single-file layout (`index.html`)

```
<style>   — all CSS inline, ending with @media(min-width:768px) desktop overrides
<body>    — login screen, app screen (header + pages + modals + nav)
<script>  — sections separated by // ── BANNER ── comments:
  SUPABASE CONFIG · SEGURANÇA · LOG · SUPABASE AUTH · SUPABASE DATA
  DADOS · CICLO FINANCEIRO · CONFIGURAÇÕES · UI · LANÇAMENTOS · FIXOS
  CARTÕES · IMPORT CSV · IMPORT EXTRATO · IMPORT FATURA PDF · RENDER
  COFRINHOS · INIT
```

### core/ — shared rules (v135–v136)

`core/{datas,ciclo,fixos,cartoes,parcelas,resumos,categorias,importacao,migracoes,comandos}.js`, re-exported by `core/index.js` (`core/package.json` = `type: module` for Node). Rules: **no DOM, no `fetch`, no app globals**; cycle functions take `cfg` as the first argument, data functions take `db`; "today" is a parameter (`hojeEm(fuso)` for the server). Memo caches are pure (keyed by every input). `syncFaturas(db)` mutates the `db` it receives (and returns it).

- **App wiring:** `index.html` keeps the **same global function names** as thin wrappers (`function getCicloStr(m,y){return core.getCicloStr(dbCiclo().cfg,m,y);}`), so call sites, inline handlers and tests are untouched. `dbCiclo()` returns `db`, or — while `cicloIniTmp` (preview anchors) is set — a shallow copy with `cfg = core.cfgComAncoras(db.cfg, cicloIniTmp)`; read wrappers that depend on the cycle use it, mutating ones pass the real `db`.
- **Loading:** a classic-script `carregarCore()` injects an **import map** that maps every `core/<f>.js` to `core/<f>.js?v=APP_VERSION` (so even the modules' internal imports bust the 10-min Pages cache) and does `import('./core/index.js')` → `window.core`; **`init()` runs only after it resolves**. On a load failure the page reloads itself once (`ff_core_retry` in sessionStorage), then shows a toast. **Adding a file to `core/` ⇒ add it to `CORE_ARQS` (index.html) and `CORE` (sw.js)** — an E2E test checks both lists against the folder and that every file loads with `?v=`.
- `sw.js` precaches `core/*.js?v=<ver>` and, offline, serves a cached copy of a core file ignoring the query.
- **`importacao.js` (v136):** the whole Pluggy triage minus the screen — `indicesSync`, `buildSyncCandidates`, `aplicarRegrasCat`, `montarFixosSup` (cycle via `cfgComAncoras(db.cfg, ancorasMarcadas(ancoras))`), `autoVincular`, `sugestoesFixo`, `fixoSup`/`donoFixo`, `suprimirFixo`, and `aplicarTriagem(db,cands,fixosSup,ancoras,hoje)` (the former body of `confirmarMergeSync`, incl. `syncFaturas`). The UI keeps the preview state (`syncCands`, `syncFixosSup`, `syncAncoras`) and passes it in. `pluggyLastSync` now comes from the `hoje` argument (the app passes local `hoje()`; it used to be `toISOString()` = UTC date, a day ahead after 21h BRT).
- **`migracoes.js` (v136):** `SCHEMA_VERSION` (the app reads `core.SCHEMA_VERSION`), `migrarDados` and the five `db.mig*` repairs, plus **`migrar(db)`**, which runs them in order, sets the flags and returns `{resultados:{flag:result}, logs:[[acao,dados]]}`; `init()` logs/toasts from it. The API must call `migrar` (+ `syncFaturas`) before reading. New repair ⇒ add a step in `migrar()` with a new flag.
- **`comandos.js` (v136):** named mutations, shared by the screen and the future API: `recategorizar`, `adicionarCategoria`, `renomearCategoria`, `excluirCategoria`, `importarTriagem`. Contract: `(db,args)` → `{ok:true, log:[acao,dados], …}` or `{ok:false, erro:'codigo', mensagem}`; the command mutates `db` in place and keeps invariants (e.g. `syncFaturas` after card changes); the caller persists and logs. **New mutation reachable by the API ⇒ write it as a command.** Mutations not exposed to the API (lançamento/fixo/cartão/cofrinho forms, file imports) still live in `index.html` and use the core rules.
- Still in `index.html`: the extrato/fatura file parsers and their previews (they call core rules), and every UI-only function.

### Backend: Supabase

- Credentials: `SUPA_URL`, `SUPA_KEY` at the top of the script.
- One row per user in the `financas` table. Entire `db` object stored as JSON in the `dados` column.
- Always use `authHeaders()` for REST calls — it refreshes the access token before every request.

### In-memory state (`db`)

```
db = {
  lancs[],         // avulso/parcelado/importado transactions (sub: 'av'|'pa'|'fat'|'imp')
                   //   sub='pa' parcela: pn/pt/pid/total; reconciled adds pago/pagoData/obs
                   //   sub='imp' linked to a substituted fixo carries subGid
  fixos[],         // recurring items, versioned by gid + ini/fim month keys
  ocorrs[],        // per-month overrides or soft-deletes for a fixo
                   //   import-substitution adds sub:true + subVal to the deleted ocorr
  cartoes[],       // credit cards (max 2)
  ccLancs[],       // credit card transactions (titular: 'eu'|'fam')
  ccPagamentos[],  // legacy, unused
  catsR[],         // income categories
  catsE[],         // expense categories
  cfg,             // { modelo: 'cal'|'custom', diaInicio: number }
  cofrinhos[],     // virtual savings jars { id, nome }
  cofrinhoMovs[],  // jar movements { id, cofId, val, desc, data }
  nid, ngid, noid, ncid, nmid, // auto-increment counters — never decrement
  migParcCSV, migReconcParc2   // one-time migration guards (see Migrations)
}
```

### Persistence

`salvar()` debounces `salvarNuvem()` by 800ms. Guard: `if (!currentUser || !accessToken) return` — never saves before auth + initial load.

**Versioning + history (v132, schema in `supabase/migrations/20261127000000_financas_rev_hist.sql`).** The `financas` row has a `rev` column that a `BEFORE UPDATE` trigger (`financas_versionar`) increments on every update; the same trigger copies the **previous** `dados` into `financas_hist` (at most one snapshot per user every 15 min; kept 30 days, always the latest 20; RLS: user reads own rows). The app is an optimistic-concurrency client:
- `carregarDados()` reads `dados,rev` → `dbRev`, sets `dadosCarregados` and returns true/false. It builds `db = Object.assign(dbPadrao(), dados)` — **always over a fresh default, never over the in-memory `db`** (v137 fix: merging over the current `db` let keys from a discarded local change, e.g. `pluggyIgnored`, survive a conflict reload). `restaurarBackup` does the same. **If the load fails, `salvarNuvem` refuses to write** (init toasts a warning) — it used to save the empty default `db` over the cloud.
- `salvarNuvem()` PATCHes with `&rev=eq.<dbRev>` + `Prefer: return=representation`; the returned `rev` becomes `dbRev`. **0 rows = someone else wrote** (another device, a correction script) → `conflitoNuvem()` reloads from the cloud, re-renders and toasts (the local pending change is dropped, never written over the newer version). Saves are **serialized** (`salvando`/`salvarPend`) so a second save waits for the first's new `rev` instead of raising a false conflict.
- `salvarNuvem()` returns `true` when the cloud accepted the write; **`salvarAgora()`** skips the debounce, waits for an in-flight save and returns that result — use it when a next step may only run after the blob is persisted (e.g. marking `pendentes` resolved).
- `verificarNuvem()` on `visibilitychange` (back to the app; throttled 5s, skipped while a save is pending) compares the cloud `rev` and reloads if it changed.
- Anything writing the row outside the app (SQL, scripts) gets `rev`+history for free from the trigger; open apps pick it up on next focus/save. Restore a snapshot with `update financas set dados=(select dados from financas_hist where id=…) where user_id=…`.
- The CLI is linked to the project (`supabase db query --linked "…"`) for schema changes and inspection.

**Direct data corrections — `tools/dados.py` (v133).** Both accounts (Régis and Carla) may be corrected directly, **always with the user's explicit OK on the diff before `enviar`**. Flow: `contas` → `baixar <conta>` (`<conta>` = e-mail substring, e.g. `regis`, `carla`; files land in `tools/.dados/`, gitignored — never commit, never send elsewhere) → `aplicar <conta> fix.js` (the JS runs **inside the local `index.html`** via the test harness — mocked Supabase, real clock — with access to `db` and every app function; `syncFaturas()` is called at the end; chains on the previous `.novo.json` unless `--do-zero`; prints the record diff by id and the per-cycle receita/despesa totals that change) → show the diff to the user → `enviar <conta> -m "…"` (refuses if the cloud `rev` changed since `baixar`; snapshots the current row into `financas_hist` and updates with `rev=eq.` in one statement; appends `{ts,desc}` to `db.ajustesExternos`) → `historico` / `restaurar <conta> <id>` to undo. Prefer app functions over hand-editing arrays so invariants hold (`reescreverCat`, `syncFaturas`, ocorr/`subGid` pairs). Note that opening data in the app runs any pending migrations (`core.migrar`) — the diff shows them (e.g. an account that hasn't opened a new version yet). The app turns new `ajustesExternos` entries into an `ajuste_externo` Log entry + toast once per device (`ff_ajuste_visto`). `tools/`, `supabase/`, `pluggy/` are excluded from the published site.

### Render cycle

`render()` calls all page renderers on every navigation and mutation. Direct DOM via `innerHTML` — no reactive framework. Always call `render()` after mutating `db`.

### Financial cycle

- **Calendar** (`cfg.modelo === 'cal'`): 1st–last day of month.
- **Custom** (`cfg.diaInicio = N`): month M = day N of M-1 through day N-1 of M.
- `pertenceCiclo(dataStr, m, y)` uses **string comparison** — do NOT switch to Date comparison (midnight vs noon breaks the last day).
- `lancsDoMes()` is cycle-aware. `fixosVigentes()` is NOT — fixos always appear by calendar month. This is intentional.
- **Business-day cut + salary anchor (v128).** Cycle starts are no longer a fixed calendar day. `getCicloStr(m,y)` (cached, strings) is the single source; `getCiclo`/`pertenceCiclo`/`cicloMesKey`/`ajustarCicloInicial` all derive from it. Start of cycle (m,y) = `cfg.iniCiclo[mk]` (anchor: the day the salary actually landed) else `cicloIniRegra` = `diaInicio` of the previous month, **receded to the previous business day** when it falls on a weekend/national holiday (`feriadosBR`, incl. Carnaval/Sexta Santa/Corpus Christi; toggle `cfg.anteciparUtil`, default on). The end of a cycle is always the day before the next one's start (no gaps/overlap). Ex.: 25/10/2026 is a Sunday → Nov cycle = 23/10–24/11, Oct ends 22/10. Anchors are suggested in the sync/extrato previews by `sugerirAncorasCiclo` (income deposit 80–125% of the largest income fixo, within `ANCORA_JANELA`=7 days of the rule start), applied provisionally via `comAncoras` (temp overlay `cicloIniTmp`) to compute the fixo-suppression list, and persisted by `gravarAncoras` only on confirm. Manual set/clear in Config → Ciclo Financeiro. Changing `modelo`/`diaInicio` drops all anchors. One-time repair `migrarCicloDiaUtil()` (flag `db.migCicloUtil1`) moves/creates fixo suppressions for boundary-day transactions that changed cycle.

### Recurring items (`fixos`) versioning

Each item has a `gid`. Editing creates a new version (`ini = current mesKey`, closes old with `fim = current mesKey`). `fixosVigentes(m, y)` returns the active version per gid with `ocorrs` applied on top.

### Credit card invoices

`periodoFatura(cc, m, y)` computes the billing window for a card's invoice. `gastosCC(ccId, m, y)` returns transactions within that window. `totalFaturaEu(ccId, m, y)` sums only `titular==='eu'` (family/`'fam'` spending is "a reembolsar" and never counts as the user's expense). `syncFaturas()` rebuilds all `sub='fat'` entries in `db.lancs` using `totalFaturaEu` — **must be called** after any mutation to `db.ccLancs` or `db.cartoes`. Each `sub='fat'` lanç carries `ccId` + `ccMk` (billing `mesKey`); tapping it in the Lançamentos list expands an inline drill-down (`toggleFatura`/`drillFaturaHTML`, state `faturaExp`) listing that invoice's purchases.

**Invoice assignment is date-based, with a `fatMk` override (v107).** A ccLanc normally belongs to whichever invoice window (`periodoFatura`) its `data` falls in. But a purchase made before a card's closing that *posts late* appears on the **next** PDF invoice with an earlier date — the date model can't place it there. So a ccLanc may carry an optional `fatMk` (billing `mesKey`): when set, both `gastosCC` and `syncFaturas` **force** it into that invoice, bypassing the date window. Only the invoice-reconciliation "Adicionar" (`confAddFaltante`) sets it today.

**`'fam'` exclusion is global**: every dashboard/chart aggregating card spend must filter `titular==='eu'` (the donut, top-10, CC-vs-débito, comprometimento). Past bugs came from forgetting this.

### PDF text extraction — column-aware (v123)

The shared PDF→lines step (used by both `parsearFaturaItau`/`parsearFaturaSantander`) groups PDF.js text items by rounded Y and joins by X. **Itaú faturas lay the transaction body in two columns**, so same-Y items from left+right columns were merged into one line, and right-column transactions aligned with left-column header/payment rows were dropped (e.g. `43441386Gabrielle`, `TOKIO MARINE` were missing from conferência). Fix: `detectBoundaries(words)` finds column gutters by clustering the X of date tokens (`^\d{2}/\d{2}$`), keeping clusters with n ≥ 0.5·maxN; the split sits in the whitespace between the left column's right edge (measured only over transaction rows, to ignore full-width boleto/header lines) and the next column's date X. Lines are then emitted per column (col0 top→bottom, then col1). Single-column faturas (Santander, simple Itaú) yield no boundaries ⇒ byte-identical to before. Also: the "compras e saques" section header no longer `continue`s (a tx can share its line), and in **conferência mode** the international `Repasse de IOF em R$ X,XX` line (no date ⇒ `TX_RE` misses it) is emitted as an `IOF` item so it matches the site's IOF lanç.

### Invoice reconciliation (Conferência da fatura)

`conferirFaturaPDF()` re-parses a card's PDF fatura in "conferência" mode (`conferindoFatura=true`, so the fatura parsers skip their cross-source dedup and yield the raw list) and `conferirFaturaDiff()` diffs it against `gastosCC` for the current invoice. `renderConfDiff()` shows two lists: **⬇ Na fatura, faltando no site** and **⬆ No site, não está na fatura**. Matching is a multiset consume: first pass by normalized-desc + value (`dkNorm`), then a **2nd pass matches leftover parcelas by value + `pn/pt` ignoring the description** (v106) — bank descriptions drift between the PDF and predicted/Pluggy parcelas, so a parcela's identity is value + installment number. A **3rd pass (v122) matches leftover NON-parcela items by value alone (date as tiebreaker)** — imported descriptions carry reference prefixes the PDF omits (e.g. `43441386Gabrielle` vs `GABRIELLE`), so requiring desc equality made the same purchase appear on both sides ("faltando no site" + "não está na fatura"). Same card+invoice+cents ⇒ same purchase. Each "faltando" row has an editable **category select** and an **Eu/Família toggle** (v108); `confAddFaltante(i)` creates the ccLanc with the chosen `cat`/`titular` and stamps `fatMk` = the invoice being reconciled (so late-posted purchases land in this invoice, not the one their date implies). Each "sobrando" row has **two actions**: `confMoverProx(id)` **moves** the lanç to the next invoice (sets `fatMk = mesKey(curM+1, curY)` with year rollover — preserves the expense, date unchanged; for a parcela only that installment moves) and `confDelSobrando(id)` **deletes** it (for real duplicates). Moving is the common case for purchases that posted to the following month's invoice (v124). All call `syncFaturas()`+`salvar()`+re-render.

### Plan vs real reconciliation (central concept)

The app holds **planned** items (fixos, avulso parcelas) and **real** debits imported from the bank extrato (`sub='imp'`). Reconciliation avoids double-counting when a real debit pays a planned item.

- **Fixos:** during extrato import (and the Pluggy sync preview), `fixosParaSuprimir`/`syncFixosSup` lists active fixos; checking one writes a `deleted` ocorr (suppression) and links it to the matching imported debit (`subGid` on the lanç, `sub:true`+`subVal` on the ocorr). **The suppression ocorr is keyed by the transaction's *cycle* mesKey via `cicloMesKey(data)`, NOT its raw calendar month (v125)** — on a custom cycle (e.g. dia 25) a bill paid 25/09 belongs to the October cycle, and fixos are shown by `fixosVigentes(curM,curY)` (= the cycle's calendar month), so keying by the raw month `2026-09` left the suppression invisible in the October view. Both the expense and **income** fixos are offered (v125 — so the salary fixo can be reconciled against the imported deposit), matched to a candidate of the same `tipo`. The **Comprometimento da renda** chart (`renderProj`) is the canonical reconciler: for each fixo it uses **"realizado quando existe, senão planejado"** — matches a real debit (`av`/`imp`) by category+value within tolerance; if matched the fixo counts at the real value and the debit is excluded from "Variáveis", else it counts at the planned value (so the bar stays filled). Buckets: **Fixos · Parcelas · Variáveis · 💳 Cartão (sub='fat' due this month) · Livre**.
- **Avulso parcelas:** a real payment for an installment is reconciled **in place** — the parcela lanç is marked `pago:true` (+`pagoData`,`obs`) and the imported debit is **absorbed** (not created as a separate lanç), so there is exactly one row and no double-count anywhere. `matchParcelaPendente(desc,val,data,usadas,cat)` matches by **value (~2%/R$1) + month (±1)**; description containment and category only **rank** (boost), they are NOT required — bank descriptions are often opaque (e.g. "PIX TRANSF FOCA" for a "Passeio Caminho da Fé" parcela). At import this match is shown pre-checked per-row (`r.absorver`, toggle `extratoSetAbsorver`). Parcelas are **never deleted** on reconciliation, so `renderParc` progress counts `pago || data<=hoje`.

### Migrations / one-time repairs

Idempotent repair functions run in `init()` after `carregarDados()`, each guarded by a `db.*` flag so they run once per account, then `salvar()`. Pattern: detect → fix in place / create missing → log → toast count. Current ones:
- `reprocessarParcelasFaturaCSV()` (flag `db.migParcCSV`) — backfills future installments for card parcelas imported before replication existed.
- `reconciliarParcelasExistentes()` (flag `db.migReconcParc2`) — links already-imported debits to avulso parcelas (marks `pago`, recreates a missing parcela slot from the debit). Bumping to a new flag name re-runs it after a logic change.

- `repararVinculosFixos()` (flag `db.migFixoVinc1`, v131) — re-pairs debit↔fixo links made before v125/v129 (suppression keyed by calendar month instead of cycle ⇒ a cycle with fixo planned + real debit = double count; order-based pairing linked e.g. Claro → "Theo"). Window = from the first cycle with any suppression/link. Per cycle, greedy pairing of imported debits with fixo versions: learned rule > description that pays the same fixo in most cycles (2nd pass) > exact value > same category (any version) within 60%; income 80–125%. Conservative: an old suppression with no new matching debit is kept; `subVal:0` (pago por fora) and manual deletes untouched.

When changing reconciliation logic that should re-apply to existing data, introduce a **new** flag (e.g. `migReconcParc2` → `migReconcParc3`).

### Evolução (12 meses, com drill-down, v119; redesenhada v142)

Page `pg-evo` (nav 📈 "Evol.", `renderEvolucao()`). Chart of the last 12 financial cycles ending at **the cycle of today** (`evoMeses()` = `cicloMesKey(hoje())`) — it is a history and **does not follow the header month nav** (v142). **Tipo** is a segmented control (`#evo-tipo`, `evoTipo`). **Categoria** is no longer a combo: `#evo-cats` lists every category of the window side by side (12-month sparkline, monthly average, value of the selected month, orphans tagged "(removida)"); tapping a row toggles `evoCat` and the chart/drill follow it (a ✕ chip clears). `evoRegistros(m,y,t)` is the per-cycle source — `db.lancs` (except `sub='fat'`) + `db.ccLancs` (`titular==='eu'`, expense only) matched by `pertenceCiclo` — so no double-count and card 'fam' excluded (invariants 1 & 8). Hand-built inline **SVG line chart** (no chart lib, v120): polyline over 12 points, value label (`fmtK`) at each dot, subtle area fill, dashed 12-month average line; selected dot enlarged/outlined; per-column transparent `<rect>` overlays are the tap targets → `setEvoMes(mk)`. Below, `#evo-mes` lists the lançamentos of the selected month (`detRowHTML`); **tapping one opens `#ov-recat`** (see below). FAB hidden on this page.

### Corrigir lançamento + dashboard clicável (v142)

- **`#ov-recat`** (`abrirRecat(origem,id)`, z-index 110): category chips of the record's tipo + for card purchases an **Eu/Família** toggle. `salvarRecat` uses `core.recategorizar` and **`core.definirTitular`** (comandos.js; parcela ⇒ whole `pid` series; calls `syncFaturas`). Opened from the Evolução drill, the dashboard detail and the Top 10.
- **`#ov-det`** (`abrirDetDash('r'|'e')`, `abrirDetCat(cat)`, `desenharDet`): what composes a dashboard number, built by `dashRegs(modo,cat)` — `'r'/'e'` = `lancsDoMes`+fixos incl. the `sub='fat'` row (sums to `somaR/somaE`; tapping the fatura row opens that card's invoice); `'cat'` = the donut/top-10 composition (no `fat`, card purchases `titular==='eu'`). Wired to the Receitas/Despesas cards, donut legend rows, "💳 vs 💰" rows; card rows in "Cartões — fatura atual" → `abrirFaturaDash(ccId)`. "Ver os últimos 12 meses" jumps to Evolução filtered by the category (`verEvolucaoCat`).

### Revisar — removida (v142)

The 🏷️ "Revisar" tab (v114, `pg-rev`/`renderRevisar`/`recatRow`) was removed in v142: recategorizing now happens by tapping a lançamento in Evolução or in the dashboard detail (`#ov-recat`, which also sets Eu/Família). Don't bring back a parallel recategorization screen.

### Gerenciar categorias — renomear/excluir (v116–v118)

Config → Categorias lists each category as a **full-width tappable row** (`.catrow`, emoji + name + chevron) — not tiny pills — so mobile has one big touch target per item and no destructive button to mis-tap (v118 usability fix; the old ✏️/× chips were cramped). Tapping a row opens `#ov-editcat`, a **single modal with two panes**:

- **Edit pane** (`#editcat-pane`, default): name input + Salvar + a red "🗑 Excluir categoria" button + Cancelar. `editCat(t,i)` fills it and shows a usage hint (`contarCatUso`). `confirmarEditCat()` renames: validates (non-empty, not a duplicate of the same tipo — no merge), rewrites the name in `catsR`/`catsE` and calls `reescreverCat(t,antigo,novo)`.
- **Delete pane** (`#delcat-pane`): reached via `editcatIrExcluir()` (swaps panes in place — no second modal, so no z-index stacking). Shows how many records use it and a **required reassignment** `<select>` of other same-tipo categories. `confirmarDelCat()` moves everything via `reescreverCat` then splices the name out. "Voltar" (`editcatVoltar`) returns to the edit pane. Zero usage → simple confirm (no select). No other category of that tipo → blocked (create one first).

`reescreverCat(t,antigo,novo)` is the shared rewrite over all months/sources: `db.lancs` (except `sub='fat'`, whose `cat` is the hardcoded 'Cartão de Crédito' regenerated by `syncFaturas`), `db.ccLancs` (only when `t==='e'`), `db.fixos`, and non-deleted override `db.ocorrs` (the edit override at ~line 1139 carries `cat`+`tipo`). So renaming and delete-with-reassign never leave orphans. Note `emo(cat)` is name-based, so renaming can change the displayed emoji. Orphans still present are tagged "(removida)" in Evolução and in `#ov-recat`.

### Cofrinhos (savings jars)

Saldo is always computed: `cofSaldo(cofId)` sums `cofrinhoMovs` for that jar — never stored directly.

### Desktop layout

At ≥768px, CSS overrides in `@media(min-width:768px)` apply:
- `.nav` becomes a left sidebar (200px).
- `#app-screen` gets `margin-left:200px`.
- `#pg-dash.on` uses `display:flex` with `#dash-col1` and `#dash-col2` both `flex:1 1 0` (50/50), each a flex column with `gap:10px`.
- `#dash-col1` always holds 3 fixed summary elements (saldo card, `.row2`, `#d-cc-card`) at the top. The chart cards are distributed across both columns by `balanceDash()`.
- `balanceDash()` distribution is **deterministic** (no height measurement, no `requestAnimationFrame`): it appends the charts in a fixed `ORDER` list by id — even indices → `#dash-col2`, odd → `#dash-col1`. This keeps the layout identical across reloads. Re-runs on window resize (debounced 150ms). To change the chart layout, edit the `ORDER` array / parity.
- All other pages use full content width.
- Mobile layout is completely unaffected (`balanceDash()` is a no-op when `window.innerWidth < 768`).

### Security

`escHtml(s)` — always use when inserting user-sourced strings into `innerHTML`. Escapes `& < > " '`.

### Import system

- **Extrato (XLS/CSV):** auto-detects Itaú vs Santander → `db.lancs` as `sub='imp'`. Dedup by `csvKey = "data|desc|valor"`. SheetJS loaded on-demand. Also runs fixo suppression and avulso-parcela auto-reconciliation (see reconciliation section).
- **Fatura CSV/XLSX (`mostrarPreviewCSV` / `parsearFaturaXLSX`):** → `db.ccLancs`, per-row titular (Titular→`eu`, Adicional/etc→`fam`). Detects installments and **replicates future parcelas** (`sub='pa'` + `pn`/`pt`/`pid`), same as PDF. XLSX dates arrive as `dd/mm/yyyy` and values as `R$ 1,234.56` (US-style: comma=thousands, dot=decimal). Installment dedup uses **identity** `ccParcKey(l)` (cartão§descBase§valor§n/t), robust to predicted future dates — **each fatura parser must build its own `existingParc` map** (a missing declaration here caused a hard crash on import).
- **Fatura PDF:** PDF.js loaded on-demand. Parsers for Santander and Itaú detect installments (`NN/TT`) and auto-create future installment entries.

### External CDN libraries (SRI gotcha)

axios + Supabase load at the top with `integrity` (SRI). **Do not use jsDelivr `*.min.js` paths with SRI** — jsDelivr re-minifies on the fly (Terser version bumps change the bytes → hash mismatch → browser blocks the script → `supa` undefined → blank login that does nothing). Use the package's own immutable file (e.g. `dist/umd/supabase.js`, not `.min.js`) and compute its hash with `curl -s URL | openssl dgst -sha512 -binary | openssl base64 -A`. cdnjs serves files as-is (stable). On-demand libs (SheetJS, PDF.js) are loaded without SRI.

### Utilities

- `mesKey(m, y)` → `"YYYY-MM"` (m is 0-based)
- `avanca(y, m1, d, j)` — m1 is **1-based** (Janeiro = 1)
- `fmtK(v)` — compact formatter, defined **inside** `renderProj()` (local scope only)
- `varTag(cur, prev, inv)` — MoM % tag; `inv=true` means lower is better (expenses)

### Log system

`log(action, data)` writes to `localStorage` (`ff_log`, max 300 entries). When diagnosing bugs, ask the user to copy from Config → Log de atividade → "Copiar log completo".

### Backup (v102)

Config → 💾 Backup: `exportarBackup()` downloads the whole in-memory `db` as JSON (`financas-backup-<email>-<date>.json`); `restaurarBackup(input)` reads a JSON file, validates it looks like a `db` (has `lancs[]`), confirms, then `db = Object.assign({}, db, parsed)` (merges over defaults, same as `carregarDados`) and persists. Each user backs up their own account.

## Pluggy / Open Finance (promoted to production in v101)

Automatic bank sync (Open Finance aggregator). Replaces manual extrato/fatura import for connected accounts. Built in the (now retired) `lab.html`, promoted to `index.html` in v101 (`includeSandbox:false`).

**Secrets never reach the browser** (repo is public). Flow: `browser → Supabase Edge Function (holds Pluggy secrets) → Pluggy API`.
- `connect-token` — `auth → connect_token`; opens the Pluggy Connect widget (SDK pinned `cdn.pluggy.ai/pluggy-connect/v2.11.0`).
- `sync-transactions` — body `{itemId, from?, accountsOnly?, accountIds?}` → returns `{item, accounts, transactions}`. `accountsOnly` skips transactions (for the config screen); `accountIds` limits which accounts' transactions are fetched. Both functions require a valid Supabase user JWT.

**Pluggy gotchas (verified via `pluggy/*.js`):**
- `/transactions` is **deprecated (410)** → use `GET /v2/transactions`. Response `{results, next}` where `next` is already the next-page querystring (`?accountId=…&after=…`) — append it directly; do NOT wrap as `&cursor=`. v2 rejects `pageSize`/`from`/`to` (filter dates client-side; stop paginating once older than `from`).
- **Direction = sign of `amount`** for BANK accounts (negative=expense, positive=income). On CREDIT the sign is **inconsistent** (sandbox negative, real positive) — treat every card tx as an expense EXCEPT payments/refunds detected by keyword. The `type` (DEBIT/CREDIT) field is unreliable.
- One Pluggy **item = one bank**; an item can return multiple **accounts** (Itaú returns corrente + poupança). Bank name = `item.connector.name`.
- Sandbox: use connector **"Pluggy Bank"** (id 2, creds `user-ok`/`password-ok`) for reliable data; "MeuPluggy" items sometimes 404 `ITEM_NOT_FOUND`.

**`db` fields:**
- `pluggyItems[]` (item ids) · `pluggyItemNames{itemId:nome}` (bank name per connection, editable) · `pluggySeen{plId:true}` (consumed tx ids, e.g. collapsed installment members).
- `pluggyLastSync` ('YYYY-MM-DD', v103) — watermark of the last successful sync; the "trazer a partir de" field defaults to `syncFromDefault()` (= last-sync date minus a buffer, or hoje−90d on first sync), so `from` re-reads the retroactive window between sessions. **Since v137 the watermark advances in `sincronizarBanco` right after the fetched items are stored in `pendentes`** (the v105 rule — advance only at merge — existed because the triage lived only on screen; now cancelling loses nothing, the items stay pending in the cloud). If storing the rows fails, it does not advance. **`pluggyLastSync` stays the *true* last-sync date (the "Última sincronização" hint must not lie); the retroactive buffer is applied only at read time in `syncFromDefault()` (v112).** The Open Finance aggregator sometimes back-dates transactions it adds *after* a sync, so `from` = `pluggyLastSync` − `syncBufferDias()` days catches them; re-widening the window is safe (imported tx dedup by `plId`, rejected ones live in `pluggyIgnored`), so nothing needs re-marking. `pluggyBufferDias` (v113) — the buffer in days, editable in Config → 🔗 Bancos ("Recuo automático da janela"), clamped 0–90, default `SYNC_BUFFER_PADRAO=10` when unset (0 = no recuo). `onSyncBuffer()` persists it and re-fills the date field + hint live. `pluggyIgnored{plId:{desc,val,data,target}}` (v103; metadata added v104, back-compat with old `{plId:true}`) — tx the user chose NOT to import; merged into the preview's `existing` set so they never re-appear. Rejected (unchecked) candidates at `confirmarMergeSync` are recorded here. Managed via **Config → 🚫 Registros ignorados** (`abrirIgnorados`/`renderIgnorados`, modal `#ov-ignorados`): per-item `restaurarIgnorado(plId)` + `restaurarTodosIgnorados()`; the in-preview `reabilitarIgnorados()` clears all at once.
- `pluggyAccs{plAccId:{itemId,tipo,name,nome,incluir,ccId,configurado}}` — **import config, single source of truth**: BANK `incluir`; CREDIT `ccId` = app card id | `'new'` | `'ignore'`. Sync only imports accounts with `configurado` (require-config-before-import).
- `contas[{id,nome,plAccId,itemId}]` — bank-account registry (mirrors `cartoes`); imported bank lançamentos get `contaId`; the Lançamentos page filters by conta (chips).
- Imported records carry `plId` (stable Pluggy tx id) for dedup.

**Connection management:** reconnecting the same bank via Pluggy Connect creates a **new itemId** (not an update), so repeated "Conectar banco" accumulates duplicate items all returning the same accounts. `removerConexaoPluggy(itemId)` (✕ button per connection in the config screen, v127) removes an item: drops it from `pluggyItems`/`pluggyItemNames`, deletes its `pluggyAccs`/`contas` entries, keeps already-imported lançamentos. `onBancoConectado` warns when >1 connection exists. `mostrarPreviewSync` no longer opens an empty preview silently: if 0 new candidates it toasts why (data only up to the latest already-imported date ⇒ likely Open Finance lag, vs nothing returned).

**Lista "a classificar" na nuvem (v137, table `pendentes`, migration `20261201010000_pendentes.sql`).** The triage is no longer screen state. `sincronizarBanco` fetches, then `core.linhasPendentes(all, existing)` → rows `{pl_id, item_id, conta:{id,type,banco,plItemId}, transacao:<raw tx>}` are POSTed (`resolution=ignore-duplicates`, PK `(user_id, pl_id)`); only after that succeeds does `pluggyLastSync` advance (**the watermark now advances when items enter the list, not at merge** — REESTRUTURACAO 2.5) and `abrirPendentes()` opens the preview. `abrirPendentes` reads open rows, resolves as `'existente'` any whose `pl_id` is already in the blob (`core.pendentesJaResolvidos` — self-heal if a previous run saved the blob but failed to mark rows), and rebuilds candidates with `core.dadosDePendentes` → `mostrarPreviewSync` (dedup/rules/fixos always recomputed against current data). `confirmarMergeSync` applies `core.importarTriagem`, then **`await salvarAgora()` and only if the cloud accepted** PATCHes the rows `resolucao:'importado'|'ignorado'`, `resolvido_por:'app'`. Closing the preview loses nothing. Dashboard banner `#pend-banner` (top of `#dash-col1`; `atualizarPendentesBadge()` on init and on `verificarNuvem`) → `abrirPendentes()`. RLS: own rows (select/insert/update). The E2E harness simulates the table (`be.pendentes`, `be.falhar_pendentes`).

**Sync agendada na nuvem (v138, etapa 4; migration `20261201020000_sync_agendada.sql`).** `pg_cron` jobs `sync-agendada-06h` / `-18h` (`0 9 * * *` / `0 21 * * *` UTC = 06:00/18:00 BRT) `net.http_post` the Edge Function **`sync-agendada`** with header `x-cron-secret` read from Vault. The function (verify_jwt off; constant-time secret check; body `{userId}` runs a single account) loops over every `financas` row with `pluggyItems`, applying the **same core rules as the app** (`core.contasImportaveis`, `core.janelaSync`, `core.prepararContas`, `core.indicesSync`, `core.linhasPendentes`): new tx → `pendentes` (`criado_por:'nuvem'`), accounts/cards snapshot + per-connection status → **`banco_estado`** (one row per user: `contas[]` with balance/limits/close/due dates and only the account number's last 4 digits, `conexoes[]` with Pluggy status/error, `ultima_execucao`), watermark `pluggyLastSync` advanced by re-reading the blob and PATCHing with `rev=eq.` (3 tries; skipped when already today so the 18:00 run doesn't bump `rev`; **not advanced if any connection failed**), and resolved `pendentes` older than 90 days deleted. It only **reads** Pluggy (no forced item refresh — user decision). `sync-transactions` (v138) now requires a valid user session (validated against `/auth/v1/user`, not just the gateway) and **refuses an `itemId` not in that user's `dados.pluggyItems`** (403); `onBancoConectado` therefore saves immediately (`salvarAgora`). Manual run (same path as cron): `select net.http_post(url:='…/functions/v1/sync-agendada', headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='sync_agendada_secret')), body:='{}'::jsonb)` then read `net._http_response`.

**Flow:** config (`abrirConfigImport`/`salvarConfigImport`, the single settings screen for connection names + which accounts to import + card de→para) → `sincronizarBanco` (gates on config, passes `accountIds`) → `buildSyncCandidates` (BANK→`db.lancs` sub='imp' with `contaId`; CREDIT→`db.ccLancs`; **installments collapsed** into one candidate — strip trailing `N/N` from the desc — that **replicates the full series** at merge) → `mostrarPreviewSync` (compact one-line rows, per-bank grouping, editable category, Eu/Família toggle, fixo suppression) → `confirmarMergeSync`.

**Sync preview — débito↔fixo na linha (v129).** The fixo suppression is no longer a separate checkbox list matched heuristically at merge. Each bank candidate carries `_mk` (its cycle, `cicloMesKey` under the provisional anchors) and `fx = 'gid|mk'` of the fixo it paid (`fxSrc`: `'regra'` learned rule · `'auto'` exact value, unique on both sides · `'manual'`). `autoVincularSync()` applies rules first (value within ±30% of planned), then exact-value matches; near matches (2%/R$1, `syncSugs`) show as an amber "X? · É esse" chip. Layout: fixed top (`#sync-top`: "Fixos de <mês>" progress bar → `#ov-sync-fixos` sheet, tabs **A revisar / Todos / Duplicatas**; the "A revisar" list is snapshotted in `syncPendSnap` so resolved rows stay ✓ until the tab changes), scrolling `#sync-content`, fixed `#sync-foot` with the merge button. Tapping a row opens `#ov-sync-item` (fixo radio list ranked by value distance, "Lembrar nos próximos meses", category chips, Eu/Família, Importar/Não importar). The fixos sheet can link from the fixo side or mark it **pago por fora** (`f.fora` → suppression with `subVal:0`). `confirmarMergeSync` writes the ocorr via `suprimirFixoSync(f,subVal)` keyed by `f.mk` and stamps `subGid` on the new lanç, then **learns**: `db.syncRegrasFixo{regraKey(desc): gid}` for linked rows with `lembrar`, `db.syncRegrasCat{'tipo|'+regraKey: cat}` for unlinked rows whose category the user changed (applied on the next preview, rewritten by `reescreverCat`). `regraKey` = `dkNorm` minus payment-method prefixes (Pix/QR Code/boleto/TED…), letters only, first 3 words.

**Dedup layers:** (a) Pluggy×Pluggy by `plId`/`pluggySeen`; (b) Pluggy×existing by **date+value** (`syncDVKey` — names differ across sources) → pre-unchecked "possível duplicata"; (c) installments by `ccParcKey` (date-independent). The PDF/CSV fatura importers (`parsearFaturaItau/Santander`) also dedup **cross-source** so re-importing a fatura for a Pluggy-managed card doesn't duplicate: parcela by `ccParcKey` (hard skip), non-parcela by value+normalized-desc on the same card (soft "dup?").

## Clientes externos da API (v139–v140, etapas 5–6)

Edge Function **`api`** (`supabase/functions/api/`; `gravacao.ts` holds the writes; contract in **`API.md`** — keep them in sync; incompatible change ⇒ `/v2/`, never edit `/v1/` semantics). `index.ts` authenticates and routes; `v1.ts` turns core results into the public shape (**cents**, `YYYY-MM-DD`, `{mk}` = `YYYY-MM`|`atual`, opaque ids `c<n>`/`k<n>`/`a<n>`/`p<n>`, no Pluggy ids/credentials, account number last 4 only). Errors are always `{erro, mensagem}` (401/403/404/405/422/429/500).
- **Keys** (migration `20261201030000_api_clientes.sql`): table `api_clientes` (`token_hash` SHA-256, `escopos ⊂ {ler,sugerir,classificar,escrever}`, `ultimo_uso`, `revogado_em`; RLS: owner select/insert/update). Config → 🔑 Chaves da API (`renderChavesApi`/`criarChaveApi`/`revogarChaveApi`, modal `#ov-api-token`) generates `ff_`+64 hex in the browser, shows it **once**, POSTs only the hash with `escopos:['ler']`. The list loads when the Config page opens.
- **Auth**: `Authorization: Bearer <token>` → SHA-256 → `rpc/api_autenticar(p_hash)` (security definer, service_role only; `#variable_conflict use_column` — its OUT params share column names) returns the client and bumps `api_uso` (per key+minute); > 60/min ⇒ 429. Every query is pinned to the key's `user_id` (invariant 19). verify_jwt is off.
- **Reads**: load the blob over a default, run `core.migrar(db)` + `core.syncFaturas(db)` **in memory** — the API never writes on GET. `banco_estado`/`pendentes` are read lazily per request. `/v1/status` reports `APP_VERSION` from the function secret — run `tools/funcoes.sh versao` after each production push.
- **Tests**: `tests/api/api.test.ts` (contract, on the `fixtures.py` data) + E2E `chaves da API` (the harness mocks `api_clientes`, `be.api_clientes`). The mock doesn't run SQL — test schema/RPC changes against the real DB inside `begin … rollback`.
- **Writes (v140, etapa 6; migration `20261201040000_api_gravacao.sql`)** in `api/gravacao.ts`:
  - `POST /v1/pendentes/{id}/resolver` (scope `classificar`) → `core.resolverPendente` (comandos.js): runs `aplicarTriagem` on **one** candidate, rebuilt from **all** open rows by `montarTriagem` (the same builder `GET /v1/pendentes` uses — no provisional anchors, so the suggested fixo is the one applied). Keeps `pluggyLastSync` untouched, stamps `autor` on created lancs/ccLancs (not on regenerated `sub='fat'` rows) and appends to `db.ajustesExternos` via `registrarAutoria`. Blob write with `rev=eq.` → 0 rows ⇒ **409 `conflito`**; only after it succeeds is the `pendentes` row marked (`resolvido_por` = key name; a failure self-heals as `'existente'`).
  - `POST/GET /v1/sugestoes` (scope `sugerir`) → table `sugestoes` (types `recategorizar` {alvo.lancamento c<n>/k<n>, dados.categoria}, `nova_categoria`, `outro`; validated against current data; ≤100 open per key). Never touches the blob.
  - **Idempotency**: every POST requires `Idempotency-Key`; `api_idempotencia` stores (key, sha256 of method+path+body, status, response) for 24h → identical replay returns it with `Idempotent-Replay: true`; different body ⇒ 422. 409/5xx are not stored.
- **App side**: Config key card has scope checkboxes; dashboard `#sug-banner` → `#ov-sugestoes` (`atualizarSugestoesBadge` on init and `verificarNuvem`; `aceitarSugestao` applies the core command, `salvarAgora()`, and only then PATCHes `status:'aceita'`; `recusarSugestao`). Authorship: `registrarAjustesExternos` toasts "🤖 Feito por <autor>: …" and logs `ajuste_externo` with `autor`; `autorTag(l)` shows "🤖 smith" on list rows.
- **Dependentes conhecidos (Smith, 02/12/2026, `docs/specs/financas-app.md` no repo do Smith):** uma chave só, escopos `ler`+`classificar`+`sugerir`. Rotas usadas — leitura: `GET /v1/status` (`hoje`, `cicloAtual`, `conexoes`, `conexaoComProblema`, `pendentes`), `/v1/cartoes`, `/v1/cartoes/{id}/faturas/{mk}` (`totalEu`, `fechamento`), `/v1/contas` (`saldo`, `tipo`, `banco`, `final`), `/v1/ciclos/{mk}` (`fim`) e `/v1/ciclos/{mk}/{resumo|categorias|fixos}` (`vencimento`, `diaInformado`, `situacao`, `planejado`, `tipo`), `/v1/lancamentos`, `/v1/parcelas`, `/v1/familia`, `/v1/cofrinhos`, `/v1/categorias`, `/v1/pendentes` (`id`, `sugestao.{importar,categoria,titular,fixo,confianca,motivo}`); gravação: `POST /v1/pendentes/{id}/resolver` (só pelo botão do Regis) e `POST /v1/sugestoes`. Não quebrar esses campos; mudança incompatível ⇒ `/v2/`.
- Not built: `escrever` (`POST /v1/lancamentos`), auto-import of high-confidence items (REESTRUTURACAO 2.5 — would need an app toggle).

## Critical invariants — do not break

1. `pertenceCiclo` must use string comparison, not Date.
2. Call `syncFaturas()` after every mutation to `ccLancs` or `cartoes`.
3. `salvar()` guard (`if (!currentUser || !accessToken) return`) must stay. `salvarNuvem()` must keep the `rev=eq.` filter and the `dadosCarregados` guard — never a blind overwrite of the cloud row (v132).
4. Auto-increment counters (`nid`, etc.) never decrement.
5. `avanca()` takes 1-based month (`m1`); JS `Date` constructor takes 0-based.
6. Modal z-index hierarchy: `.ov` = 100, `#ov-cof-cad`/`#ov-cof-mov`/`#ov-sync-item`/`#ov-sync-fixos`/`#ov-recat` = 110, `#ov-confirm` = 120. Never close a modal to make room for another — raise z-index instead.
7. `escHtml()` on all user-sourced strings inserted via `innerHTML`.
8. Filter `titular==='eu'` everywhere card spend is aggregated for the user (`'fam'` is reimbursable, never the user's expense).
9. Each fatura parser must declare its own `existingParc` (parcela identity dedup) — a missing one throws and is caught as a generic "Erro ao ler o arquivo".
10. Reconciliation must not double-count: a reconciled avulso parcela is `pago` and absorbs its imported debit (one row); never create both. Parcelas are never deleted on reconciliation.
11. Top-level SRI must point at immutable CDN files, never jsDelivr-minified `.min.js` (see External CDN libraries).
12. Migration/repair functions are idempotent and guarded by a `db.mig*` flag; to re-apply after a logic change, use a new flag name.
13. `lab.html` / `financas_lab` were retired in v134 — don't recreate a parallel copy of the app; staging comes from tests + `rev`/history.
14. Pluggy secrets live only in Edge Function env (Supabase secrets), never in `index.html`/git. Anything under `pluggy/.env` / `supabase/.env` is gitignored — keep it that way (public repo).
15. Pluggy dedup uses `plId` (Pluggy×Pluggy) + date/value + `ccParcKey` for installments; card transaction direction comes from keyword detection, not the `amount` sign or `type` field (both unreliable on CREDIT).
16. Fixo suppression during import keys the `deleted` ocorr by the transaction's **cycle** mesKey (`cicloMesKey(data)`), never the raw calendar month — on custom cycles the display month differs from the transaction's month, and keying by the wrong one leaves the fixo visible (v125).
17. The shared PDF→lines extraction is **column-aware** (`detectBoundaries`): Itaú faturas use a 2-column body; grouping purely by Y merges columns and drops transactions. Single-column layouts (Santander) must stay byte-identical (no boundaries detected).
18. Cycle boundaries come only from `getCicloStr` (business-day rule + `cfg.iniCiclo` anchors). Never recompute a cycle with `dd>=diaInicio` or a raw `new Date(y,m-1,diaInicio)` elsewhere (v128).
19. Edge Functions that skip `verify_jwt` (`sync-agendada`, `api`) must authenticate every request themselves (secret header / client key) before touching data; functions acting for a logged-in user must derive `user_id` from the validated session and never from the request body.
20. Automatic categorization (Pluggy `mapCatPluggy`, extrato/fatura `autoCatExtrato`/`autoCatCC`) must pass through **`core.catValida(db,tipo,cat)`** — generic guesses ('Alimentação', 'Transporte', 'Moradia'…) map to a synonym the account has, else 'Outros', else the last category; `aplicarTriagem` re-validates (a pending row may predate a deletion) and `recategorizar` refuses a non-existent category. Before v142 the guesses recreated categories the user had deleted.
