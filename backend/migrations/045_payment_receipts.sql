-- Email receipts for money received. On by default for a verified email; only payments that arrive
-- after the email was verified (or receipts were turned on) are mailed, so nobody gets their history.
alter table stellar_emails add column receipts boolean not null default true;
alter table stellar_emails add column receipts_since timestamptz not null default now();

-- One receipt per incoming payment (same key as stellar_incoming), claimed before it is sent.
create table stellar_receipts (
  address      text not null,
  tx           text not null,
  asset        text not null,
  from_address text not null,
  status       text not null check (status in ('sending', 'sent', 'skipped', 'failed')),
  error        text,
  created_at   timestamptz not null default now(),
  primary key (address, tx, asset, from_address)
);
