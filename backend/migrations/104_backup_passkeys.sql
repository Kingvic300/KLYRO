-- Backup passkeys on Bitcoin and Gno.land: the wallet's keys there, encrypted on the person's device with a secret only
-- that one passkey can give (WebAuthn PRF). Klyro cannot open them. One row for each passkey of a wallet.
create table passkey_vaults (
  wallet      text not null,
  public_key  text not null,                 -- base64 of the 65-byte passkey key, as the Stellar contract keeps it
  ciphertext  text not null check (length(ciphertext) <= 4096),
  saved_by    text not null,                 -- the passkey that made the copy, so one that opens these keys itself
  has_btc     boolean not null default false,
  has_gno     boolean not null default false,
  created_at  timestamptz not null default now(),
  primary key (wallet, public_key)
);
