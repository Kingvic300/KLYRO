-- KYC tiers, as Nigerian banks do: NIN (tier 1), BVN (tier 2), address and ID review (tier 3).
-- NIN and BVN numbers are never stored: only a keyed hash (to stop one identity verifying
-- many accounts) and the last four digits (to show the user which one they used).
create table kyc (
  address        text primary key,
  tier           smallint not null default 0 check (tier between 0 and 3),
  first_name     text,
  last_name      text,
  dob            date,
  nin_hash       text unique,
  nin_last4      text,
  nin_at         timestamptz,
  bvn_hash       text unique,
  bvn_last4      text,
  bvn_at         timestamptz,
  address_json   jsonb,
  id_type        text,
  id_last4       text,
  tier3_status   text not null default 'none' check (tier3_status in ('none', 'pending', 'approved', 'rejected')),
  tier3_note     text,
  updated_at     timestamptz not null default now()
);
