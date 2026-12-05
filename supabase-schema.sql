-- ============================================================================
-- FoodBridge — Supabase PostgreSQL Schema, Grants & Admin RLS Policies
-- Run this script in your Supabase Dashboard -> SQL Editor -> New Query:
-- https://supabase.com/dashboard/project/cghxwwjxistjuvcyingi/sql/new
-- ============================================================================

-- 1. Pickup Bookings Table (Landing Page Booking Form + NGO Claim Records)
create table if not exists public.pickup_bookings (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (char_length(full_name) between 2 and 100),
  email text not null check (char_length(email) between 5 and 160),
  phone text not null check (char_length(phone) between 7 and 24),
  organization text not null default '' check (char_length(organization) <= 120),
  role text not null check (role in ('donor', 'ngo')),
  food_type text not null check (food_type in ('cooked_meal', 'bakery', 'produce', 'packaged', 'other')),
  estimated_servings integer not null check (estimated_servings between 1 and 10000),
  pickup_address text not null check (char_length(pickup_address) between 3 and 240),
  pickup_datetime timestamptz not null,
  notes text not null default '' check (char_length(notes) <= 600),
  status text not null default 'pending' check (status in ('pending', 'claimed', 'confirmed', 'completed', 'cancelled')),
  created_at timestamptz not null default now()
);

create index if not exists idx_pickup_bookings_created_at
  on public.pickup_bookings (created_at desc);

-- Table-level privileges:
--   anon: write-only INSERT (cannot read/edit/delete others' PII)
--   authenticated: INSERT + admin-gated SELECT/UPDATE/DELETE via RLS below
grant usage on schema public to anon, authenticated;
grant insert on table public.pickup_bookings to anon, authenticated;
grant select, update, delete on table public.pickup_bookings to authenticated;

alter table public.pickup_bookings enable row level security;

drop policy if exists "Allow public booking inserts" on public.pickup_bookings;
create policy "Allow public booking inserts"
  on public.pickup_bookings
  for insert
  to anon, authenticated
  with check (status in ('pending', 'claimed'));

drop policy if exists "Admin read pickup bookings" on public.pickup_bookings;
create policy "Admin read pickup bookings"
  on public.pickup_bookings
  for select
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');

drop policy if exists "Admin update pickup bookings" on public.pickup_bookings;
create policy "Admin update pickup bookings"
  on public.pickup_bookings
  for update
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');

drop policy if exists "Admin delete pickup bookings" on public.pickup_bookings;
create policy "Admin delete pickup bookings"
  on public.pickup_bookings
  for delete
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');

-- 2. Surplus Food Donations Table (Sync from Donor Dashboard + Admin Management)
create table if not exists public.donations (
  id uuid primary key default gen_random_uuid(),
  external_id text unique,
  donor_name text not null check (char_length(donor_name) between 2 and 120),
  title text not null check (char_length(title) between 3 and 120),
  category text not null check (category in ('cooked_meal', 'bakery', 'produce', 'packaged', 'other')),
  diet_type text not null check (diet_type in ('veg', 'non_veg', 'vegan')),
  quantity numeric not null check (quantity > 0 and quantity <= 10000),
  unit text not null check (unit in ('servings', 'kg')),
  description text not null default '' check (char_length(description) <= 600),
  address text not null check (char_length(address) between 3 and 240),
  phone text not null check (char_length(phone) between 7 and 24),
  expires_at timestamptz not null,
  status text not null default 'available' check (status in ('available', 'claimed', 'picked_up', 'expired', 'cancelled')),
  created_at timestamptz not null default now()
);

-- Ensure existing donations table accepts 'cancelled' status too
alter table public.donations drop constraint if exists donations_status_check;
alter table public.donations
  add constraint donations_status_check
  check (status in ('available', 'claimed', 'picked_up', 'expired', 'cancelled'));

create index if not exists idx_donations_created_at
  on public.donations (created_at desc);

grant insert on table public.donations to anon, authenticated;
grant select, update, delete on table public.donations to authenticated;

alter table public.donations enable row level security;

drop policy if exists "Allow donation inserts" on public.donations;
create policy "Allow donation inserts"
  on public.donations
  for insert
  to anon, authenticated
  with check (status = 'available');

drop policy if exists "Admin read donations" on public.donations;
create policy "Admin read donations"
  on public.donations
  for select
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');

drop policy if exists "Admin update donations" on public.donations;
create policy "Admin update donations"
  on public.donations
  for update
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');

drop policy if exists "Admin delete donations" on public.donations;
create policy "Admin delete donations"
  on public.donations
  for delete
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'dhyans9164@gmail.com');
