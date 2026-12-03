-- StockProfit Support: einmalig im Supabase SQL Editor ausführen.
-- Nutzer können nur ihre eigenen Support-Anfragen erstellen und lesen.
-- Antworten/Status kann der Betreiber im Supabase Table Editor pflegen.

create table if not exists public.support_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null,
  subject text not null,
  message text not null,
  screenshot_data text,
  status text not null default 'Offen',
  admin_reply text,
  created_at timestamptz not null default now()
);

alter table public.support_requests enable row level security;

-- Zugriff über die Data API erlauben (neue Tabellen sind oft nicht automatisch freigegeben).
-- Die Regeln unten sorgen weiterhin dafür, dass jeder nur seine eigenen Anfragen sieht.
grant select, insert on public.support_requests to authenticated;

 drop policy if exists "Users can read their own support requests" on public.support_requests;
create policy "Users can read their own support requests"
  on public.support_requests for select
  to authenticated
  using (auth.uid() = user_id);

 drop policy if exists "Users can create their own support requests" on public.support_requests;
create policy "Users can create their own support requests"
  on public.support_requests for insert
  to authenticated
  with check (auth.uid() = user_id);

create index if not exists support_requests_user_created_idx
  on public.support_requests (user_id, created_at desc);
