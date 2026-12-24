-- Recovery code: the Bitcoin and Gno keys, encrypted on the person's device with a code Klyro never sees, and the
-- address the code controls as an extra owner of their Base and Monad wallet. `id` is derived from the code.
create table recovery_vaults (
  wallet      text primary key,
  id          text not null unique check (id ~ '^[0-9a-f]{64}$'),
  evm_owner   text not null check (evm_owner ~ '^0x[0-9a-f]{40}$'),
  ciphertext  text not null check (length(ciphertext) <= 4096),
  has_btc     boolean not null default false,
  has_gno     boolean not null default false,
  created_at  timestamptz not null default now()
);

-- Email recovery: the address that may approve moving a wallet to a new device. Fixed when it is turned on, so
-- changing the wallet's email later (with a stolen sign-in, say) does not change who can recover it.
create table email_guardians (
  wallet      text primary key,
  email       text not null check (length(email) <= 254),
  created_at  timestamptz not null default now()
);
create index email_guardians_email on email_guardians (email);
