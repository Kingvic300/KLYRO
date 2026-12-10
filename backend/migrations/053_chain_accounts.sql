-- Every chain account of an identity, one row per (chain, network) (docs/MULTICHAIN_PLAN.md §2 and §4).
--
-- Lifecycle (`status`), tracked per chain so one chain's trouble never touches another:
--   derived      the address is computed (counterfactual); Klyro has not recorded it with that chain's code
--   registered   Klyro records it (Stellar: stellar_accounts; Starknet: starknet_accounts); it can receive
--   active       the account exists on-chain (deployed, or a native address that needs no deployment)
--   suspended    switched off by Klyro staff or a risk rule
--   unavailable  provisioning failed; `last_error` says why and a later read retries
--
-- `controller` is how the account is controlled (§5): native_passkey (Sui), programmable_passkey (a
-- contract that verifies the passkey: Stellar, Starknet), passkey_assisted, watch_only.
--
-- Stellar and Starknet rows are kept in step by triggers on stellar_accounts, stellar_devices and
-- starknet_accounts. Sui rows and on-chain deployment checks are written by service/identity.

create table chain_accounts (
  id          bigserial primary key,
  identity_id uuid not null references identities (id) on delete cascade,
  chain       text not null,
  network     text not null,
  address     text not null,
  controller  text not null check (controller in ('native_passkey', 'programmable_passkey', 'passkey_assisted', 'watch_only')),
  status      text not null default 'derived' check (status in ('derived', 'registered', 'active', 'suspended', 'unavailable')),
  deployed_at timestamptz,
  last_error  text,
  checked_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (identity_id, chain, network),
  unique (chain, network, address)
);

-- Which passkeys each chain account trusts. A device added or removed on one chain may not be on another
-- yet (§2.2); this is where that shows.
create table chain_account_keys (
  chain_account_id bigint not null references chain_accounts (id) on delete cascade,
  public_key       bytea not null,
  status           text not null default 'active' check (status in ('active', 'revoked')),
  updated_at       timestamptz not null default now(),
  primary key (chain_account_id, public_key)
);

-- Backfill Stellar: deployment is checked on-chain by the service on first read.
insert into chain_accounts (identity_id, chain, network, address, controller, status, created_at, updated_at)
select identity_id, 'stellar', network, address, 'programmable_passkey', 'registered', created_at, created_at from stellar_accounts;
insert into chain_account_keys (chain_account_id, public_key, status, updated_at)
select c.id, d.public_key, case when d.removed_at is null then 'active' else 'revoked' end, coalesce(d.removed_at, d.added_at)
  from stellar_devices d join chain_accounts c on c.chain = 'stellar' and c.address = d.address;

-- Backfill Starknet.
insert into chain_accounts (identity_id, chain, network, address, controller, status, deployed_at, created_at, updated_at)
select a.identity_id, 'starknet', s.network, s.address, 'programmable_passkey', case when s.deployed_at is null then 'registered' else 'active' end, s.deployed_at, s.created_at, s.created_at
  from starknet_accounts s join stellar_accounts a on a.address = s.wallet;
insert into chain_account_keys (chain_account_id, public_key)
select c.id, s.public_key from starknet_accounts s join chain_accounts c on c.chain = 'starknet' and c.network = s.network and c.address = s.address;

-- A new Stellar account: its identity (052) and now its Stellar chain account and first key.
create or replace function identity_for_stellar_account() returns trigger language plpgsql as $$
declare iid uuid; cid bigint;
begin
  if new.identity_id is not null then return null; end if;
  insert into identities (created_at, updated_at) values (new.created_at, new.created_at) returning id into iid;
  update stellar_accounts set identity_id = iid where address = new.address;
  insert into chain_accounts (identity_id, chain, network, address, controller, status, created_at, updated_at)
  values (iid, 'stellar', new.network, new.address, 'programmable_passkey', 'registered', new.created_at, new.created_at)
  returning id into cid;
  insert into chain_account_keys (chain_account_id, public_key) values (cid, new.public_key) on conflict do nothing;
  return null;
end $$;

-- Device changes also update the keys the Stellar chain account trusts.
create or replace function identity_passkey_sync() returns trigger language plpgsql as $$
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
  insert into chain_account_keys (chain_account_id, public_key, status, updated_at)
  select c.id, new.public_key, case when new.removed_at is null then 'active' else 'revoked' end, now()
    from chain_accounts c where c.identity_id = iid and c.chain = 'stellar' and c.address = new.address
  on conflict (chain_account_id, public_key) do update set status = excluded.status, updated_at = excluded.updated_at
    where chain_account_keys.status is distinct from excluded.status;
  return null;
end $$;

-- Starknet accounts: registered when recorded, active once deployed; removed with the row.
create function chain_account_for_starknet() returns trigger language plpgsql as $$
declare iid uuid; cid bigint;
begin
  if tg_op = 'DELETE' then
    delete from chain_accounts where chain = 'starknet' and network = old.network and address = old.address;
    return null;
  end if;
  select identity_id into iid from stellar_accounts where address = new.wallet;
  if iid is null then return null; end if;
  insert into chain_accounts (identity_id, chain, network, address, controller, status, deployed_at, created_at, updated_at)
  values (iid, 'starknet', new.network, new.address, 'programmable_passkey', case when new.deployed_at is null then 'registered' else 'active' end, new.deployed_at, new.created_at, now())
  on conflict (identity_id, chain, network) do update set
    status = case when chain_accounts.status in ('suspended') then chain_accounts.status else excluded.status end,
    deployed_at = excluded.deployed_at, last_error = null, updated_at = now()
  returning id into cid;
  insert into chain_account_keys (chain_account_id, public_key) values (cid, new.public_key) on conflict do nothing;
  return null;
end $$;
create trigger starknet_accounts_chain after insert or update or delete on starknet_accounts for each row execute function chain_account_for_starknet();
