-- v132 · Controle de versão + histórico automático da tabela financas.
--
-- rev: incrementado pelo trigger a cada UPDATE. O app grava com o filtro
--      rev=eq.<versão carregada>; 0 linhas afetadas = outro lugar gravou antes
--      (outro aparelho, script de correção) → o app recarrega em vez de sobrescrever.
-- financas_hist: cópia da versão ANTERIOR antes de cada gravação, no máximo uma a
--      cada 15 min por usuário (uma sessão de edição = um ponto de restauração).
--      Retenção: 30 dias, mantendo sempre as 20 mais recentes.

alter table public.financas add column if not exists rev integer not null default 0;

create table if not exists public.financas_hist (
  id bigserial primary key,
  user_id uuid not null,
  rev integer not null,
  dados jsonb not null,
  salvo_em timestamptz not null default now()
);
create index if not exists financas_hist_user_idx on public.financas_hist (user_id, salvo_em desc);

alter table public.financas_hist enable row level security;
drop policy if exists "hist_select_proprio" on public.financas_hist;
create policy "hist_select_proprio" on public.financas_hist for select using (auth.uid() = user_id);

create or replace function public.financas_versionar() returns trigger
language plpgsql security definer set search_path = public as $$
declare ult timestamptz;
begin
  new.rev := old.rev + 1;
  if new.dados is distinct from old.dados then
    select max(salvo_em) into ult from financas_hist where user_id = old.user_id;
    if ult is null or ult < now() - interval '15 minutes' then
      insert into financas_hist (user_id, rev, dados) values (old.user_id, old.rev, old.dados);
      delete from financas_hist
       where user_id = old.user_id
         and salvo_em < now() - interval '30 days'
         and id not in (select id from financas_hist where user_id = old.user_id order by salvo_em desc limit 20);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists financas_versionar on public.financas;
create trigger financas_versionar before update on public.financas
  for each row execute function public.financas_versionar();
