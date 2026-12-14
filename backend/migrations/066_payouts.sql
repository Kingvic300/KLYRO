-- Money Klyro is sending. The transaction hash is saved before broadcast, so after a crash or a timeout
-- Klyro can ask the chain what happened and finish or resend by itself.
create table payouts (
  key        text primary key,
  attempt    text not null,
  hash       text,
  max_time   bigint,
  done       boolean not null default false,
  updated_at timestamptz not null default now()
);
create index payouts_open on payouts (updated_at) where not done;
