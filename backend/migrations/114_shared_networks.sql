-- An app's access to an account covers Stellar alone, unless its owner was asked for every network and agreed.
alter table app_account_access add column if not exists networks boolean not null default false;
