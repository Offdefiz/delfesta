-- Delfesta — schema no Supabase (Postgres)
-- Como usar: no painel do Supabase, abra SQL Editor, cole este arquivo
-- inteiro e clique em Run. Depois copie a connection string em
-- Project Settings > Database > Connection string (use a do "pooler",
-- porta 6543, para deploy em Render/Railway/Fly) e defina como
-- DATABASE_URL no ambiente da plataforma. O servidor também cria a
-- tabela sozinho na primeira subida; este SQL é para deixar tudo
-- pronto e auditável antes.
create table if not exists public.delfesta_state (
  id int primary key,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

-- Estado da festa é acessado só pelo servidor (connection string direta),
-- nunca pelo navegador: RLS ligado e sem policies = ninguém via API pública.
alter table public.delfesta_state enable row level security;
