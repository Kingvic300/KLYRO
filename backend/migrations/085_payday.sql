-- Payday: the share of each USDC payment a person wants ready to cash out. Shares sent to other people are
-- automation_rules (split_incoming). This one never moves money by itself: a cash-out is approved with the passkey.
create table payday_plans (
  address       text primary key,
  bank_percent  integer not null check (bank_percent between 1 and 100),
  since         timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
