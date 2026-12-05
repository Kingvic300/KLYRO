-- Klyro's fee on a paid request when it was taken from the payment itself (the app received the rest).
alter table payment_requests add column klyro_fee text;
