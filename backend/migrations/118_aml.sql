-- Sanctions lists, compliance alerts, and the identity record the law asks for after an account closes (service/aml/).
create table sanctions_lists (
  list       text primary key,
  entries    integer not null default 0,
  source     text,
  loaded_at  timestamptz,
  tried_at   timestamptz,
  error      text
);
create table sanctions_entries (
  list   text not null,
  ref    text not null,
  kind   text not null check (kind in ('person', 'entity')),
  name   text not null,
  names  jsonb not null, -- [{ "name": "…", "low": false }]
  born   integer[] not null default '{}',
  primary key (list, ref)
);

create table aml_alerts (
  id            text primary key,
  kind          text not null,
  status        text not null default 'open' check (status in ('open', 'review', 'cleared', 'reported')),
  -- Refuses new naira orders for this person or bank account until cleared. Never holds money already in an account.
  blocks        boolean not null default false,
  address       text,
  app_id        text,
  customer_ref  text,
  summary       text not null,
  detail        jsonb not null default '{}',
  dedupe        text not null unique,
  report_ref    text,
  due_at        timestamptz not null default now() + interval '24 hours',
  told_at       timestamptz,
  closed_by     text,
  closed_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index aml_alerts_open on aml_alerts (created_at desc) where status in ('open', 'review');
create index aml_alerts_by_address on aml_alerts (address) where address is not null;

-- Staff reasoning. `subject` is an alert or a closed account. Only ever added to.
create table aml_notes (
  id         bigint generated always as identity primary key,
  subject    text not null,
  note       text not null,
  author     text not null,
  created_at timestamptz not null default now()
);
create index aml_notes_by_subject on aml_notes (subject, id);
create or replace function aml_notes_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'aml_notes is append-only';
end $$;
create trigger aml_notes_no_change before update or delete on aml_notes for each row execute function aml_notes_append_only();

create table closed_accounts (
  id           text primary key,
  address      text not null,
  record       text not null, -- sealed (service/stellar/secrets.ts)
  closed_at    timestamptz not null default now(),
  delete_after timestamptz not null
);
create index closed_accounts_by_address on closed_accounts (address);

-- One-way code of the bank account paid, so several people paying one account can be noticed.
alter table cashout_orders add column account_key text;
create index cashout_orders_by_bank_account on cashout_orders (account_key, created_at) where account_key is not null;

alter table staff_emails drop constraint if exists staff_emails_role_check;
alter table staff_emails add constraint staff_emails_role_check check (role in ('owner', 'operations', 'finance', 'support', 'developer', 'analyst', 'compliance'));
