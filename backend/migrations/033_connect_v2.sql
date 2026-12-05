-- Who pays Klyro's fee on a payment request: 'merchant' (taken from the payment) or 'payer' (added on top).
alter table dev_apps add column fee_paid_by text not null default 'merchant' check (fee_paid_by in ('merchant', 'payer'));
alter table payment_requests add column fee_paid_by text not null default 'merchant' check (fee_paid_by in ('merchant', 'payer'));
-- Retries of POST /payment-requests with the same key return the same request; the app's own JSON.
alter table payment_requests add column idempotency_key text;
alter table payment_requests add column metadata jsonb;
create unique index payment_requests_idem on payment_requests (app_id, idempotency_key) where idempotency_key is not null;
-- Refunds: a Klyro payout back to the payer, linked to its request.
alter table klyro_payouts add column request_id text references payment_requests (id);
alter table payment_requests add column refunded_amount text not null default '0';
-- A user's cash-out opened from an app's cashOut(): the app gets cashout.<status> webhooks for it.
alter table cashout_orders add column via_app_id text references dev_apps (id);
-- A second, read-only API key per app.
alter table dev_apps add column read_key_hash text unique;
alter table dev_apps add column read_key_prefix text;
