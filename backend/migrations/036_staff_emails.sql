-- Klyro Admin sign-in: staff are email addresses that get a one-time code. The first ones come
-- from STAFF_EMAILS; staff add the rest here. Staff wallets and the shared admin token are gone.
create table staff_emails (
  email     text primary key check (email = lower(email)),
  added_by  text,
  added_at  timestamptz not null default now()
);
drop table staff_wallets;
