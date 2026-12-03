-- Who invited whom: set once, when a wallet is created from someone's invite link.
alter table stellar_accounts add column referred_by text;
create index stellar_accounts_referred_by on stellar_accounts (referred_by, created_at desc) where referred_by is not null;
