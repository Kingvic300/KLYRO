-- Klyro usernames: one short, public name per Stellar wallet, so people can be paid as @name
-- instead of by a 56-character address. A wallet can change or drop its name; a dropped name
-- is free for someone else.
create table stellar_usernames (
  name        text primary key check (name ~ '^[a-z0-9_]{3,20}$'),
  address     text not null unique,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
