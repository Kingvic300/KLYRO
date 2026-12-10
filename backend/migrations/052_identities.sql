-- One Klyro identity per person (docs/MULTICHAIN_PLAN.md §2, milestone M-2).
--
-- Until now the Stellar account address was the identity. An identity is now its own row; the Stellar
-- account, and every other chain account (053), points at it. Nothing existing changes shape: the
-- Stellar tables keep their keys, and every API keeps taking the Stellar address.
--
-- The tables are kept in step by triggers on the tables the app already writes, so every existing write
-- path (sign-up, add or remove a device, recovery, account deletion) updates them without code changes:
--   stellar_accounts insert  -> a new identity (053 adds its Stellar chain account)
--   stellar_devices write    -> the identity's passkey list
--   stellar_accounts delete  -> the identity and everything under it (account deletion)

create table identities (
  id          uuid primary key default gen_random_uuid(),
  status      text not null default 'active' check (status in ('active', 'locked', 'suspended')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Every passkey the person has registered with Klyro. `status` is Klyro's view (revoked once removed);
-- which keys each chain account trusts on-chain is chain_account_keys (053).
create table identity_passkeys (
  identity_id   uuid not null references identities (id) on delete cascade,
  -- Uncompressed SEC1 P-256 point (65 bytes).
  public_key    bytea not null,
  -- COSE algorithm: -7 = ES256 (P-256). Recorded so a post-quantum key can be added later (§16).
  alg           integer not null default -7,
  credential_id text,
  label         text not null,
  status        text not null default 'active' check (status in ('active', 'revoked')),
  added_at      timestamptz not null default now(),
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  primary key (identity_id, public_key)
);
create index identity_passkeys_by_key on identity_passkeys (public_key);

-- Backfill: one identity per existing Stellar account, created with the account's own timestamp.
alter table stellar_accounts add column identity_id uuid;
update stellar_accounts set identity_id = gen_random_uuid() where identity_id is null;
insert into identities (id, created_at, updated_at) select identity_id, created_at, created_at from stellar_accounts;
alter table stellar_accounts add constraint stellar_accounts_identity_fk foreign key (identity_id) references identities (id);
create unique index stellar_accounts_by_identity on stellar_accounts (identity_id);

insert into identity_passkeys (identity_id, public_key, credential_id, label, status, added_at, revoked_at, last_used_at)
select a.identity_id, d.public_key, d.credential_id, d.label,
       case when d.removed_at is null then 'active' else 'revoked' end, d.added_at, d.removed_at, d.last_used_at
  from stellar_devices d join stellar_accounts a on a.address = d.address;

-- A new Stellar account gets its identity. AFTER INSERT, so `insert ... on conflict do nothing` (sign-up
-- retried) never creates a stray identity.
create function identity_for_stellar_account() returns trigger language plpgsql as $$
declare iid uuid;
begin
  if new.identity_id is not null then return null; end if;
  insert into identities (created_at, updated_at) values (new.created_at, new.created_at) returning id into iid;
  update stellar_accounts set identity_id = iid where address = new.address;
  return null;
end $$;
create trigger stellar_accounts_identity after insert on stellar_accounts for each row execute function identity_for_stellar_account();

-- Device labels, additions, removals and last use flow into the identity's passkey list.
create function identity_passkey_sync() returns trigger language plpgsql as $$
declare iid uuid;
begin
  select identity_id into iid from stellar_accounts where address = new.address;
  if iid is null then return null; end if;
  insert into identity_passkeys (identity_id, public_key, credential_id, label, status, added_at, revoked_at, last_used_at)
  values (iid, new.public_key, new.credential_id, new.label, case when new.removed_at is null then 'active' else 'revoked' end, new.added_at, new.removed_at, new.last_used_at)
  on conflict (identity_id, public_key) do update set
    credential_id = coalesce(excluded.credential_id, identity_passkeys.credential_id),
    label = excluded.label,
    status = excluded.status,
    revoked_at = excluded.revoked_at,
    last_used_at = greatest(identity_passkeys.last_used_at, excluded.last_used_at);
  return null;
end $$;
create trigger stellar_devices_identity after insert or update on stellar_devices for each row execute function identity_passkey_sync();

-- Deleting the account (close.service) deletes the identity, its passkeys and its chain accounts.
create function identity_on_stellar_delete() returns trigger language plpgsql as $$
begin
  if old.identity_id is not null then delete from identities where id = old.identity_id; end if;
  return null;
end $$;
create trigger stellar_accounts_identity_delete after delete on stellar_accounts for each row execute function identity_on_stellar_delete();
