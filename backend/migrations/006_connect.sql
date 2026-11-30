-- Klyro Connect: developer apps, API keys (hashed), allowed origins, metered usage.
create table dev_apps (
  id              text primary key,
  owner           text not null,
  name            text not null,
  origins         text[] not null default '{}',
  key_hash        text not null unique,
  key_prefix      text not null,
  webhook_url     text,
  webhook_secret  text not null,
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz
);
create index dev_apps_owner on dev_apps (owner);

create table dev_usage (
  app_id  text not null references dev_apps (id) on delete cascade,
  day     date not null,
  metric  text not null,
  count   bigint not null default 0,
  amount  numeric not null default 0,
  primary key (app_id, day, metric)
);

alter table payment_requests add column app_id text references dev_apps (id);
