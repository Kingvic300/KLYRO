-- Email for Stellar wallets: verified with a 6-digit code, then used for security alerts
-- (sign-ins on new devices, passkey changes, recovery, lock). Codes reuse email_codes.
create table stellar_emails (
  address     text primary key,
  email       text not null check (length(email) <= 254),
  verified_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table email_codes alter column account_id drop not null;
alter table email_codes add column stellar_address text;
alter table email_codes add constraint email_codes_owner check ((account_id is null) <> (stellar_address is null));
create index email_codes_stellar on email_codes (stellar_address, purpose, created_at desc) where stellar_address is not null;
