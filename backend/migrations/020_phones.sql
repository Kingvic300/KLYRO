-- Pay by phone number: a wallet links a Nigerian mobile number after proving it owns it with an
-- SMS code. One number per wallet and one wallet per number; a recycled number moves to whoever
-- verifies it last. Codes are stored only as an HMAC.
create table stellar_phones (
  phone        text primary key,
  address      text not null unique,
  verified_at  timestamptz not null default now()
);

create table phone_codes (
  id           text primary key,
  address      text not null,
  phone        text not null,
  code_hash    bytea not null,
  attempts     int not null default 0,
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index phone_codes_recent on phone_codes (address, created_at);
create index phone_codes_phone on phone_codes (phone, created_at);
