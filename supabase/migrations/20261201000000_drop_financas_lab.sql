-- v134: aposenta o ambiente de staging lab.html (REESTRUTURACAO.md, etapa 0).
-- A tabela financas_lab só era usada pelo lab.html, removido neste mesmo commit.
drop table if exists public.financas_lab;
