-- v139 · Balcão (API) — chaves de cliente (REESTRUTURACAO.md, etapa 5).
--
-- api_clientes: uma chave por cliente externo (ex.: "smith"). Guarda só o SHA-256 do token; o
--   token em claro aparece uma única vez, no app, na criação. O dono cria, lista e revoga pelas
--   próprias permissões (RLS). A Edge Function `api` resolve a chave com a service_role e prende
--   toda consulta ao user_id dela — não existe parâmetro "de qual usuário".
-- api_uso: contador de pedidos por chave e minuto (limite na função; ex.: 60/min).
-- api_autenticar(hash): numa chamada só, acha a chave ativa, conta o uso do minuto e atualiza
--   ultimo_uso (no máximo 1x/min). Só a service_role executa.

create table if not exists public.api_clientes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  nome text not null check (length(nome) between 1 and 40),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  escopos text[] not null default '{ler}'
    check (escopos <@ array['ler', 'sugerir', 'classificar', 'escrever']::text[] and cardinality(escopos) > 0),
  criado_em timestamptz not null default now(),
  ultimo_uso timestamptz,
  revogado_em timestamptz
);
create index if not exists api_clientes_user_idx on public.api_clientes (user_id);

alter table public.api_clientes enable row level security;
drop policy if exists "api_clientes_select_proprio" on public.api_clientes;
create policy "api_clientes_select_proprio" on public.api_clientes for select using (auth.uid() = user_id);
drop policy if exists "api_clientes_insert_proprio" on public.api_clientes;
create policy "api_clientes_insert_proprio" on public.api_clientes for insert with check (auth.uid() = user_id);
drop policy if exists "api_clientes_update_proprio" on public.api_clientes;
create policy "api_clientes_update_proprio" on public.api_clientes for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.api_uso (
  cliente_id uuid not null references public.api_clientes(id) on delete cascade,
  minuto timestamptz not null,
  n integer not null default 0,
  primary key (cliente_id, minuto)
);
alter table public.api_uso enable row level security;   -- sem políticas: só a service_role

create or replace function public.api_autenticar(p_hash text)
returns table (cliente_id uuid, user_id uuid, nome text, escopos text[], usos_no_minuto integer)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare c record; v integer;
begin
  select a.id, a.user_id, a.nome, a.escopos into c
    from api_clientes a where a.token_hash = p_hash and a.revogado_em is null;
  if not found then return; end if;
  insert into api_uso as u (cliente_id, minuto, n) values (c.id, date_trunc('minute', now()), 1)
    on conflict (cliente_id, minuto) do update set n = u.n + 1
    returning u.n into v;
  update api_clientes a set ultimo_uso = now()
    where a.id = c.id and (a.ultimo_uso is null or a.ultimo_uso < now() - interval '1 minute');
  if v = 1 then delete from api_uso a where a.cliente_id = c.id and a.minuto < now() - interval '1 hour'; end if;
  return query select c.id, c.user_id, c.nome, c.escopos, v;
end $$;
revoke all on function public.api_autenticar(text) from public, anon, authenticated;
grant execute on function public.api_autenticar(text) to service_role;
