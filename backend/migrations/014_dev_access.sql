-- Developer access is by invitation: developers apply, Klyro reviews, and an approved applicant gets
-- a one-time invite code that unlocks the developer console for their Klyro wallet.
create table dev_access_requests (
  id            text primary key,
  name          text not null,
  company       text not null,
  email         text not null,
  website       text,
  use_case      text not null,
  volume        text,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'redeemed')),
  note          text,
  code_hash     text unique,
  code_expires  timestamptz,
  redeemed_by   text,
  created_at    timestamptz not null default now(),
  reviewed_at   timestamptz,
  redeemed_at   timestamptz
);
create index dev_access_requests_status on dev_access_requests (status, created_at desc);

-- Klyro wallets that may use the developer console (create apps and API keys).
create table dev_accounts (
  address     text primary key,
  request_id  text references dev_access_requests (id),
  company     text,
  approved_at timestamptz not null default now()
);
