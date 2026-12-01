-- The provider's fee on a naira quote, in kobo. amount_ngn is what actually moves:
-- the naira the user pays (onramp, fee included) or receives (offramp, fee deducted).
alter table ngn_quotes add column fee_ngn bigint not null default 0 check (fee_ngn >= 0);
