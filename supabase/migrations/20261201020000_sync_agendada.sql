-- v138 · Sincronização com o banco na nuvem (REESTRUTURACAO.md, etapa 4).
--
-- banco_estado: retrato das contas e cartões vindos da Pluggy na última leitura (saldo,
--   limite, fechamento/vencimento) e a situação de cada conexão (para avisar senha expirada /
--   consentimento vencido). Uma linha por usuário, gravada pela função sync-agendada.
-- Agendamento: pg_cron chama a Edge Function sync-agendada às 06:00 e 18:00 de Brasília
--   (09:00 e 21:00 UTC; o Brasil não tem horário de verão desde 2019). A função é protegida
--   por um segredo próprio (header x-cron-secret), guardado no Vault como
--   'sync_agendada_secret' e nos secrets da função como SYNC_AGENDADA_SECRET — o valor nunca
--   entra no repositório (criado à parte: ver tools/funcoes.sh).

create table if not exists public.banco_estado (
  user_id uuid primary key references auth.users(id) on delete cascade,
  atualizado_em timestamptz not null default now(),
  contas jsonb not null default '[]',     -- [{id,type,subtype,name,final,banco,balance,creditLimit,availableCreditLimit,balanceCloseDate,balanceDueDate}]
  conexoes jsonb not null default '[]',   -- [{itemId,nome,status,executionStatus,lastUpdatedAt,erro}]
  ultima_execucao jsonb                   -- {em, novas, erro?}
);
alter table public.banco_estado enable row level security;
drop policy if exists "banco_estado_select_proprio" on public.banco_estado;
create policy "banco_estado_select_proprio" on public.banco_estado for select using (auth.uid() = user_id);

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
declare j text;
begin
  foreach j in array array['sync-agendada-06h', 'sync-agendada-18h'] loop
    if exists (select 1 from cron.job where jobname = j) then perform cron.unschedule(j); end if;
  end loop;
end $$;

select cron.schedule('sync-agendada-06h', '0 9 * * *', $cron$
  select net.http_post(
    url := 'https://wnllrhszlantunpwozhv.supabase.co/functions/v1/sync-agendada',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sync_agendada_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$cron$);

select cron.schedule('sync-agendada-18h', '0 21 * * *', $cron$
  select net.http_post(
    url := 'https://wnllrhszlantunpwozhv.supabase.co/functions/v1/sync-agendada',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sync_agendada_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$cron$);
