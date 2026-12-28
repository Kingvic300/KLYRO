-- A recovery the owner of Klyro approved with their own passkey, for someone who lost their device and their email:
-- who approved it and why. Null when an email code started it.
alter table account_recoveries add column approved_by text;
alter table account_recoveries add column approved_reason text;
