-- Night guard: hours its owner chose when only a small total can leave the wallet. A change made during those hours
-- waits in `pending` until they end, so whoever holds the phone at night cannot switch it off.
create table night_guards (
  address      text primary key,
  is_on        boolean not null,
  start_min    integer not null check (start_min between 0 and 1439),
  end_min      integer not null check (end_min between 0 and 1439),
  tz           text not null,
  limit_cents  bigint not null check (limit_cents >= 0),
  pending      jsonb,
  pending_at   timestamptz,
  updated_at   timestamptz not null default now()
);

-- What left each wallet in one night, in US cents. Taken before a payment is sent, given back if it is refused.
create table night_spend (
  address  text not null,
  night    text not null,
  cents    bigint not null,
  primary key (address, night)
);

-- Payments put off to the morning. Only a note of what to send: nothing leaves until its owner approves it.
create table night_held (
  id          text primary key,
  address     text not null,
  asset       text not null,
  to_address  text not null,
  amount      text not null,
  status      text not null default 'waiting' check (status in ('waiting', 'ready', 'sent', 'cancelled')),
  release_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index night_held_address on night_held (address, created_at desc);
create index night_held_due on night_held (release_at) where status = 'waiting';
