-- The amount a payment request was actually paid with. A request may leave the amount open; then
-- this is the only record of what was paid (for the webhook, metering and lookups).
alter table payment_requests add column paid_amount text;
create index payment_requests_paid_tx on payment_requests (paid_tx) where paid_tx is not null;
