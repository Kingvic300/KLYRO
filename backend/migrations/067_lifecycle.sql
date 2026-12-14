-- One lifecycle state per payment (service/payments/lifecycle.ts). `status` keeps its old values for the API.
alter table payment_intents add column state text check (state in ('INITIATED', 'PROCESSING', 'PENDING', 'UNKNOWN', 'SUCCESS', 'FAILED', 'REVERSAL_PENDING', 'REVERSED', 'REFUND_PENDING', 'REFUNDED', 'RECONCILIATION_REQUIRED', 'EXPIRED'));
-- Set when an order tried a move the table does not allow.
alter table payment_intents add column flagged_at timestamptz;
create index payment_intents_open on payment_intents (updated_at) where state in ('PROCESSING', 'PENDING');
alter table payment_events add column from_state text;
alter table payment_events add column to_state text;

-- Wallet moves and Klyro payouts get a record too.
alter table payment_intents drop constraint payment_intents_source_check;
alter table payment_intents add constraint payment_intents_source_check check (source in ('cashout', 'onramp', 'bill', 'bridge', 'cctp', 'bridge_in', 'move', 'payout'));
alter table payment_intents drop constraint payment_intents_kind_check;
alter table payment_intents add constraint payment_intents_kind_check check (kind in ('cash_out', 'buy', 'bill', 'bridge', 'cross_chain', 'receive_crypto', 'move', 'payout'));
create trigger wallet_moves_payment after insert or update on wallet_moves for each row execute function payment_enqueue('move');
create trigger klyro_payouts_payment after insert or update on klyro_payouts for each row execute function payment_enqueue('payout');
-- Queue everything once, so existing payments get a state.
insert into payment_outbox (source, source_id)
  select source, source_id from payment_intents
  union select 'move', id from wallet_moves
  union select 'payout', id from klyro_payouts
on conflict do nothing;
