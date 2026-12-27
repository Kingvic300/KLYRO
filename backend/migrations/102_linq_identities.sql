-- One person, one Linq customer, whichever Klyro wallet or Connect app they come through. Linq keeps one customer per
-- email and per NIN, so a person it already verified for Klyro is found again here by the keyed hash of their NIN.
-- The NIN itself is never stored.
create table linq_identities (
  nin_hash    text primary key,
  linq_ref    text not null unique,
  first_name  text not null,
  last_name   text not null,
  created_at  timestamptz not null default now()
);
insert into linq_identities (nin_hash, linq_ref, first_name, last_name)
select k.nin_hash, c.customer_ref, c.first_name, c.last_name
from linq_customers c join kyc k on k.address = c.address
where c.verified_at is not null and k.nin_hash is not null
on conflict do nothing;

-- The Linq customer an app's customer shares with their wallet or another app; null when they have their own (linq_ref).
alter table connect_naira_customers add column shared_ref text;
