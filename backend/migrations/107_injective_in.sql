-- INJ into USDC in Klyro (src/service/cctp/injective-in.ts). Each account has one address on Injective, whose key Klyro derives;
-- INJ sent there is swapped, burned over Circle, and lands in the account on Stellar.
create table injective_addresses (
  address         text primary key,             -- the Klyro (Stellar) account
  deposit_address text not null unique check (deposit_address ~ '^0x[0-9a-f]{40}$'),
  created_at      timestamptz not null default now(),
  -- Looked at every few seconds until then, and once an hour after.
  watch_until     timestamptz not null default now(),
  checked_at      timestamptz not null default now()
);
create index injective_addresses_due on injective_addresses (checked_at);

create table injective_swaps (
  id              text primary key,
  address         text not null references injective_addresses (address),
  status          text not null default 'swapping' check (status in ('swapping', 'burning', 'fee', 'done')),
  -- INJ in its smallest unit (18 decimals); USDC in 6 decimals.
  inj_in          text not null,
  usdc_units      text,
  fee_units       text,
  swap_tx         text,
  burn_tx         text,
  fee_tx          text,
  -- The transaction in flight, saved before it is sent: { hash, raw, nonce, at }.
  evm_pending     jsonb,
  attempts        int not null default 0,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
-- One at a time per address: its whole balance belongs to that one.
create unique index injective_swaps_open on injective_swaps (address) where status <> 'done';
create index injective_swaps_by_account on injective_swaps (address, created_at desc);
