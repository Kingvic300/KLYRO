-- Staff roles, staff notes on a wallet, and account locks. Everyone who is staff today stays Owner.
alter table staff_emails add column if not exists role text not null default 'owner' check (role in ('owner', 'operations', 'finance', 'support', 'analyst'));
create table if not exists staff_notes (
  id         bigint generated always as identity primary key,
  address    text not null,
  note       text not null,
  author     text not null,
  created_at timestamptz not null default now()
);
create index if not exists staff_notes_address on staff_notes (address, id desc);
-- A locked wallet cannot use Klyro to move money. The chain account stays the owner's.
create table if not exists wallet_locks (
  address    text primary key,
  reason     text not null,
  locked_by  text not null,
  locked_at  timestamptz not null default now()
);
