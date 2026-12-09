-- Rule-based automations on Stellar: "when X happens, send to Y". Each rule acts through its own
-- session key, which the contract fixes to one token, one recipient and a total, until it expires:
-- the server holding the key can never pay anyone else or more than the owner approved.
--
--   split_incoming  when money arrives in `asset`, send `percent` of it to the recipient
--   sweep_above     when the `asset` balance is over `keep`, send the excess to the recipient
--   price_trigger   once XLM's price goes `price_op` (above/below) `price_usd`, send `amount`, then stop
create table automation_rules (
  id                  text primary key,
  address             text not null,
  kind                text not null check (kind in ('split_incoming', 'sweep_above', 'price_trigger')),
  asset               text not null check (asset in ('XLM', 'USDC')),
  to_address          text not null,
  label               text,
  percent             numeric(5, 2) check (percent is null or (percent > 0 and percent <= 100)),
  keep                text,
  price_op            text check (price_op is null or price_op in ('above', 'below')),
  price_usd           numeric(20, 7),
  amount              text,
  session_public      text not null,
  session_secret_enc  text not null,
  ends_at             timestamptz not null,
  active              boolean not null default true,
  next_check_at       timestamptz not null default now(),
  runs                integer not null default 0,
  last_tx             text,
  last_error          text,
  created_at          timestamptz not null default now(),
  check (
    (kind = 'split_incoming' and percent is not null) or
    (kind = 'sweep_above' and keep is not null) or
    (kind = 'price_trigger' and price_op is not null and price_usd is not null and amount is not null)
  )
);
create index automation_rules_by_account on automation_rules (address, created_at desc);
create index automation_rules_due on automation_rules (next_check_at) where active;

-- Every time a rule fired. `trigger_ref` makes each trigger act once: the incoming payment's tx for
-- a split, the check time for a sweep, 'price' for a one-shot price rule.
create table automation_runs (
  id           bigserial primary key,
  rule_id      text not null references automation_rules (id) on delete cascade,
  trigger_ref  text not null,
  amount       text not null,
  status       text not null check (status in ('sending', 'sent', 'failed')),
  tx_hash      text,
  error        text,
  at           timestamptz not null default now(),
  unique (rule_id, trigger_ref)
);
create index automation_runs_by_rule on automation_runs (rule_id, at desc);
