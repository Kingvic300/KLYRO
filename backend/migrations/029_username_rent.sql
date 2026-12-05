-- Usernames are rented by the month: an order pays for 1 to 12 months, and renewing adds that many.
-- Orders from before this were for a year.
alter table username_orders add column months int not null default 12 check (months between 1 and 12);
alter table username_orders alter column months drop default;
alter table stellar_usernames alter column expires_at set default now() + interval '1 month';
