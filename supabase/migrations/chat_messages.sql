-- Chat memory for netlify/functions/chat-support.js (replaces n8n's in-workflow
-- "Window Buffer Memory"). Run once in the Supabase SQL editor (prod + staging).

create table if not exists public.chat_messages (
  id          bigserial primary key,
  session_id  text        not null,
  role        text        not null check (role in ('user', 'assistant')),
  content     text        not null,
  created_at  timestamptz not null default now()
);

create index if not exists chat_messages_session_idx
  on public.chat_messages (session_id, created_at desc);

-- Only the service-role key (used by Netlify functions) may read/write.
alter table public.chat_messages enable row level security;

-- Optional housekeeping: delete chat history older than 30 days.
-- delete from public.chat_messages where created_at < now() - interval '30 days';
