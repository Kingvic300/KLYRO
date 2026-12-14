-- A bill nobody paid used to stay 'awaiting_payment' for ever. It now ends as 'expired'.
alter table bill_orders drop constraint bill_orders_status_check;
alter table bill_orders add constraint bill_orders_status_check check (status in ('awaiting_payment', 'paid', 'delivered', 'failed', 'refunded', 'expired'));
