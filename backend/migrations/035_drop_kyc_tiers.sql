-- Account tiers are gone: a NIN is checked by Linq for naira payments, and this table only keeps
-- its keyed hash (so one NIN cannot verify many wallets) and last four digits. Drop the tier,
-- BVN, date of birth, home address and ID columns, and the data in them.
alter table kyc
  drop column tier,
  drop column dob,
  drop column bvn_hash,
  drop column bvn_last4,
  drop column bvn_at,
  drop column address_json,
  drop column id_type,
  drop column id_last4,
  drop column tier3_status,
  drop column tier3_note;
