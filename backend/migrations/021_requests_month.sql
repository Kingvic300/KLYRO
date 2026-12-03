-- Requests addressed to another Klyro wallet: shown in that wallet's app to pay or decline.
alter table payment_requests add column payer_address text;
alter table payment_requests add column declined_at timestamptz;
alter table payment_requests drop constraint payment_requests_status_check;
alter table payment_requests add constraint payment_requests_status_check check (status in ('open', 'pending', 'paid', 'failed', 'expired', 'refunded', 'declined'));
create index payment_requests_payer on payment_requests (payer_address, created_at desc) where payer_address is not null;

-- Money that arrived, kept once seen (the network only serves about a week of events),
-- so the monthly summary can count money in.
create table stellar_incoming (
  address     text not null,
  tx          text not null,
  asset       text not null,
  from_address text not null,
  amount      text not null,
  at          timestamptz not null,
  primary key (address, tx, asset, from_address)
);
create index stellar_incoming_at on stellar_incoming (address, at desc);
