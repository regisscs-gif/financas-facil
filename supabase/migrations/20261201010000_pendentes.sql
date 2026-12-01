-- v137 · Lista "a classificar" persistida (REESTRUTURACAO.md, etapa 3).
--
-- Cada transação nova da Pluggy vira uma linha pendente até ser triada (no app ou, depois,
-- pela API). Guarda a transação BRUTA (formato da Edge Function sync-transactions) e a conta
-- de origem; os candidatos (dedup, regras, fixos, parcelas agrupadas) são remontados pelo
-- core/ na hora de mostrar, sempre contra os dados atuais. Uma linha cujo pl_id já está no
-- pacotão (importado, visto ou ignorado) é dada como resolvida ('existente') na próxima leitura
-- — se a gravação cair entre o pacotão e esta tabela, nada se perde nem duplica.

create table if not exists public.pendentes (
  user_id uuid not null references auth.users(id) on delete cascade,
  pl_id text not null,                   -- id estável da transação na Pluggy
  item_id text,                          -- conexão Pluggy de origem
  conta jsonb not null default '{}',     -- {id, type, banco, plItemId}
  transacao jsonb not null,              -- {plId, accountId, accountType, description, amount, date, category, installment}
  criado_por text not null default 'app',  -- 'app' | 'nuvem' (sync agendada)
  criado_em timestamptz not null default now(),
  resolvido_em timestamptz,
  resolucao text check (resolucao in ('importado', 'ignorado', 'existente')),
  resolvido_por text,                    -- 'app' | 'smith' | ...
  primary key (user_id, pl_id)
);
create index if not exists pendentes_abertos_idx on public.pendentes (user_id) where resolvido_em is null;

alter table public.pendentes enable row level security;
drop policy if exists "pendentes_select_proprio" on public.pendentes;
create policy "pendentes_select_proprio" on public.pendentes for select using (auth.uid() = user_id);
drop policy if exists "pendentes_insert_proprio" on public.pendentes;
create policy "pendentes_insert_proprio" on public.pendentes for insert with check (auth.uid() = user_id);
drop policy if exists "pendentes_update_proprio" on public.pendentes;
create policy "pendentes_update_proprio" on public.pendentes for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Limpeza dos resolvidos antigos: feita pela sync agendada (etapa 4).
