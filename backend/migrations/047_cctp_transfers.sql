-- Cross-chain USDC by Circle CCTP V2, Stellar → Base, through Klyro:
--   1. The user pays Klyro (a payment request: a normal transfer, held to the account's limits and allowlist).
--   2. Klyro's paymaster burns the amount on Stellar for minting to the user's Base address.
--   3. Circle attests; Klyro's relayer calls receiveMessage on Base, which mints to that address.
-- `completed` needs step 3 confirmed on Base. A burn is never repeated: once burned, the only way
-- forward is to mint the attested message, which anyone can do and which Base accepts only once.
create table cctp_transfers (
  id            text primary key,
  address       text not null,
  network       text not null,
  from_chain    text not null check (from_chain = 'stellar'),
  to_chain      text not null check (to_chain = 'base'),
  recipient     text not null check (recipient ~ '^0x[0-9a-fA-F]{40}$'),
  amount        text not null,
  fee           text not null,
  request_id    text unique,
  status        text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'paid', 'burned', 'attested', 'completed', 'refunded', 'failed', 'expired', 'requires_attention')),
  paid_tx       text,
  burn_tx       text,
  message_nonce text,
  mint_tx       text,
  minted_units  text,
  refund_tx     text,
  refund_amount text,
  error         text,
  attempts      integer not null default 0,
  deadline      timestamptz not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index cctp_transfers_by_account on cctp_transfers (address, created_at desc);
create index cctp_transfers_open on cctp_transfers (updated_at) where status in ('paid', 'burned', 'attested', 'awaiting_payment');

-- One payment record each, and books in the ledger.
alter table payment_intents drop constraint payment_intents_source_check;
alter table payment_intents add constraint payment_intents_source_check check (source in ('cashout', 'onramp', 'bill', 'bridge', 'cctp'));
alter table payment_intents drop constraint payment_intents_kind_check;
alter table payment_intents add constraint payment_intents_kind_check check (kind in ('cash_out', 'buy', 'bill', 'bridge', 'cross_chain'));
create trigger cctp_transfers_payment after insert or update on cctp_transfers for each row execute function payment_enqueue('cctp');

alter table ledger_journals drop constraint ledger_journals_source_check;
alter table ledger_journals add constraint ledger_journals_source_check check (source in ('cashout', 'onramp', 'bill', 'cctp'));
create trigger cctp_transfers_ledger after insert or update on cctp_transfers for each row execute function ledger_enqueue('cctp');
