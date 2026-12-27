-- Accounts being moved to a new device with an emailed code: what staff sent, when the wait ends, and that the owner was
-- told it is over. One row for each account, its latest recovery. The chain decides; this only follows it.
create table account_recoveries (
  wallet         text primary key,
  link_sent_at   timestamptz,
  link_sent_by   text,                       -- the staff member who sent the link
  new_key        text,                       -- base64 of the 65-byte key of the device that asked
  started_at     timestamptz,
  ready_at       timestamptz,                -- when the wait ends
  ready_told_at  timestamptz,
  ended_at       timestamptz,
  outcome        text check (outcome in ('recovered', 'cancelled')),
  updated_at     timestamptz not null default now()
);
create index account_recoveries_open on account_recoveries (ready_at) where started_at is not null and ended_at is null;
