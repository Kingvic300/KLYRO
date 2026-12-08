-- The name the person typed as it appears on their BVN or NIN, checked against the name the bank
-- holds for their refund account. A mismatch does not block them; it flags the profile for review.
alter table naira_profiles
  add column id_name    text,
  add column name_match boolean,
  add column flagged_at timestamptz;

create index naira_profiles_flagged on naira_profiles (flagged_at) where flagged_at is not null;
