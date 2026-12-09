-- Buying with naira on Linq: the name given for the NIN is checked against the name the bank holds
-- for the buyer's own account. A mismatch does not block them; it flags the customer for review.
-- Only the bank's name and the account's last four digits are kept.
alter table linq_customers
  add column bank_name         text,
  add column account_last4     text,
  add column bank_account_name text,
  add column name_match        boolean,
  add column flagged_at        timestamptz;

create index linq_customers_flagged on linq_customers (flagged_at) where flagged_at is not null;
