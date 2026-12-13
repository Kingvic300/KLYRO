-- Disputes worked as cases, and a Developer staff role.
alter table transaction_disputes add column if not exists assignee text;
alter table transaction_disputes add column if not exists priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent'));
create table if not exists dispute_notes (
  id         bigint generated always as identity primary key,
  dispute_id text not null references transaction_disputes(id) on delete cascade,
  note       text not null,
  author     text not null,
  created_at timestamptz not null default now()
);
create index if not exists dispute_notes_by_dispute on dispute_notes (dispute_id, id);
alter table staff_emails drop constraint if exists staff_emails_role_check;
alter table staff_emails add constraint staff_emails_role_check check (role in ('owner', 'operations', 'finance', 'support', 'developer', 'analyst'));
