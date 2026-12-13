-- The server log and grouped errors shown in Admin. Rows older than 14 days are deleted.
create table if not exists error_groups (
  id          bigint generated always as identity primary key,
  fingerprint text not null unique,
  message     text not null,
  place       text,
  count       integer not null default 1,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  status      text not null default 'open' check (status in ('open', 'resolved')),
  resolution  text,
  resolved_by text,
  stack       text
);
create table if not exists server_logs (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  level      text not null check (level in ('info', 'warn', 'error')),
  kind       text not null check (kind in ('request', 'app', 'security', 'error')),
  message    text not null,
  request_id text,
  method     text,
  path       text,
  status     integer,
  ms         integer,
  meta       jsonb,
  stack      text,
  group_id   bigint references error_groups(id) on delete set null
);
create index if not exists server_logs_at on server_logs (at);
create index if not exists server_logs_kind on server_logs (kind, id desc);
create index if not exists server_logs_request on server_logs (request_id) where request_id is not null;
create index if not exists server_logs_group on server_logs (group_id, id desc) where group_id is not null;
