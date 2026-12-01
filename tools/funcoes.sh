#!/usr/bin/env bash
# Edge Functions do FinançasFácil (publicadas daqui, pelo Supabase CLI).
#
#   tools/funcoes.sh check            # copia o core/ e roda deno check em todas as funções
#   tools/funcoes.sh deploy <nome>    # check + publica (sync-agendada e api sem verify_jwt: têm auth própria)
#   tools/funcoes.sh segredo          # gera/troca o segredo do agendador (secrets da função + Vault)
#
# O core/ (regras) é a fonte única; supabase/functions/_shared/core/ é uma CÓPIA gerada aqui
# (gitignored) porque o deploy só empacota o que está dentro de supabase/functions/.
set -euo pipefail
cd "$(dirname "$0")/.."
REF=wnllrhszlantunpwozhv
SEM_JWT="sync-agendada api"   # autenticam por conta própria (segredo do cron / chave de cliente)

copiar_core() {
  rm -rf supabase/functions/_shared/core
  mkdir -p supabase/functions/_shared/core
  cp core/*.js supabase/functions/_shared/core/
}

checar() {
  copiar_core
  for f in supabase/functions/*/index.ts; do
    case "$f" in */_shared/*) continue;; esac
    deno check --quiet "$f"
    echo "✓ $f"
  done
}

case "${1:-}" in
  check) checar ;;
  deploy)
    nome="${2:?uso: tools/funcoes.sh deploy <nome>}"
    checar
    flag=""
    for s in $SEM_JWT; do [ "$s" = "$nome" ] && flag="--no-verify-jwt"; done
    supabase functions deploy "$nome" --project-ref "$REF" $flag
    ;;
  segredo)
    s="$(openssl rand -hex 32)"
    supabase secrets set --project-ref "$REF" SYNC_AGENDADA_SECRET="$s" >/dev/null
    supabase db query --linked "do \$\$ begin
      if exists (select 1 from vault.secrets where name='sync_agendada_secret') then
        perform vault.update_secret((select id from vault.secrets where name='sync_agendada_secret'), '$s');
      else perform vault.create_secret('$s', 'sync_agendada_secret'); end if; end \$\$;" >/dev/null
    echo "✓ segredo do agendador gerado (secrets da função + Vault). O valor não é exibido."
    ;;
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
