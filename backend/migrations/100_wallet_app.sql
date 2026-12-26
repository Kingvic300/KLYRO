-- The Klyro Connect app a wallet was created through, for staff. It says where a person came from; it gives the app no access.
alter table stellar_accounts add column app_id text references dev_apps (id);
create index stellar_accounts_by_app on stellar_accounts (app_id, created_at desc) where app_id is not null;

-- Before this, the Connect popup only named the wallet's first passkey after the app. Match those where one app alone has that name.
update stellar_accounts a set app_id = m.id
  from (select distinct on (d.address) d.address, d.label from stellar_devices d order by d.address, d.added_at) f
  join (select min(id) as id, name from dev_apps group by name having count(*) = 1) m on f.label = 'Klyro (' || m.name || ')'
 where a.address = f.address and a.app_id is null;
