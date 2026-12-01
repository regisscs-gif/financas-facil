-- v140 · Balcão: gravação (REESTRUTURACAO.md, etapa 6).
--
-- sugestoes: o que um cliente da API (ex.: Smith) propõe e o dono aceita ou recusa no app
--   (recategorizar um lançamento, criar uma categoria, ou um recado livre). A API só insere
--   (service_role); o dono lê e muda o status pelo app (RLS).
-- api_idempotencia: resposta de cada gravação por (chave de cliente, Idempotency-Key), guardada
--   por 24 h — um reenvio devolve a mesma resposta sem gravar de novo. Só a service_role.

create table if not exists public.sugestoes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cliente_id uuid references public.api_clientes(id) on delete set null,
  autor text not null,
  tipo text not null check (tipo in ('recategorizar', 'nova_categoria', 'outro')),
  alvo jsonb,
  dados jsonb not null default '{}',
  motivo text not null check (length(motivo) between 1 and 500),
  status text not null default 'aberta' check (status in ('aberta', 'aceita', 'recusada')),
  criado_em timestamptz not null default now(),
  resolvido_em timestamptz
);
create index if not exists sugestoes_abertas_idx on public.sugestoes (user_id) where status = 'aberta';
alter table public.sugestoes enable row level security;
drop policy if exists "sugestoes_select_proprio" on public.sugestoes;
create policy "sugestoes_select_proprio" on public.sugestoes for select using (auth.uid() = user_id);
drop policy if exists "sugestoes_update_proprio" on public.sugestoes;
create policy "sugestoes_update_proprio" on public.sugestoes for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.api_idempotencia (
  cliente_id uuid not null references public.api_clientes(id) on delete cascade,
  chave text not null check (length(chave) between 1 and 200),
  hash_pedido text not null,
  status integer not null,
  resposta jsonb not null,
  criado_em timestamptz not null default now(),
  primary key (cliente_id, chave)
);
alter table public.api_idempotencia enable row level security;   -- sem políticas: só a service_role
