-- A person's own note and tag on a payment in their activity, synced across their devices. Never shown to anyone else.
create table payment_notes (
  address text not null,
  row_id text not null,
  note text,
  tag text,
  updated_at timestamptz not null default now(),
  primary key (address, row_id)
);
