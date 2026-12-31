-- When a scheduled payment was meant to run. A payment that is tried again later no longer moves every payment after it.
alter table stellar_recurring add column if not exists slot_at timestamptz;
