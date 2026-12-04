-- A NIN verified with Linq counts as Tier 1. Accounts verified with Linq before this change get
-- the tier now (no NIN hash: the number was never kept, so it can't be backfilled).
insert into kyc (address, tier, first_name, last_name, nin_at)
select address, 1, first_name, last_name, verified_at from linq_customers where verified_at is not null
on conflict (address) do update set tier = greatest(kyc.tier, 1), nin_at = coalesce(kyc.nin_at, excluded.nin_at), updated_at = now();
