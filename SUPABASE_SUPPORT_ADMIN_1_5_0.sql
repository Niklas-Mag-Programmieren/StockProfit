-- StockProfit 1.5.0: Support-Adminrechte einmalig im Supabase SQL Editor ausführen.
-- Die bestehende Tabelle user_data wird NICHT verändert.
-- Nur die festgelegte Ersteller-UID darf alle Support-Anfragen lesen und beantworten.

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
grant select, insert, update on public.support_requests to authenticated;

drop policy if exists "Users can read their own support requests" on public.support_requests;
create policy "Users can read their own support requests"
  on public.support_requests for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own support requests" on public.support_requests;
create policy "Users can create their own support requests"
  on public.support_requests for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "StockProfit creator can read all support requests" on public.support_requests;
create policy "StockProfit creator can read all support requests"
  on public.support_requests for select to authenticated
  using (auth.uid() = '3f18fcd9-c161-466d-aa7b-4d8efecc1b27'::uuid);

drop policy if exists "StockProfit creator can update support requests" on public.support_requests;
create policy "StockProfit creator can update support requests"
  on public.support_requests for update to authenticated
  using (auth.uid() = '3f18fcd9-c161-466d-aa7b-4d8efecc1b27'::uuid)
  with check (auth.uid() = '3f18fcd9-c161-466d-aa7b-4d8efecc1b27'::uuid);

create index if not exists support_requests_user_created_idx
  on public.support_requests (user_id, created_at desc);
