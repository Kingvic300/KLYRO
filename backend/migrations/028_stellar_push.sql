-- Web Push subscriptions: the browsers (usually phones) that want a notification when another
-- device asks this wallet to approve something. One row per browser; a dead one is removed when
-- its push service says it is gone.
create table stellar_push_subscriptions (
  endpoint    text primary key,
  address     text not null,
  p256dh      text not null,
  auth        text not null,
  device      text,
  created_at  timestamptz not null default now()
);
create index stellar_push_subscriptions_address on stellar_push_subscriptions (address, created_at desc);
