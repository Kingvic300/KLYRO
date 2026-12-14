-- The owner can call off a bill or a payment request nobody has paid yet.
alter table bill_orders drop constraint bill_orders_status_check;
alter table bill_orders add constraint bill_orders_status_check check (status in ('awaiting_payment', 'paid', 'delivered', 'failed', 'refunded', 'expired', 'cancelled'));
alter table payment_requests drop constraint payment_requests_status_check;
alter table payment_requests add constraint payment_requests_status_check check (status in ('open', 'pending', 'paid', 'failed', 'expired', 'refunded', 'declined', 'cancelled'));
