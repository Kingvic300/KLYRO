-- One link that pays many people an equal share. The money stays in the giver's wallet: the wallet contract caps the key held here to the
-- total and an end time, and the unique rows below give each wallet one share.
create table giveaways (
  id                  text primary key,
  address             text not null,
  asset               text not null check (asset in ('XLM', 'USDC')),
  share               text not null,
  shares              int not null check (shares between 2 and 100),
  note                text,
  session_public      text not null unique,
  session_secret_enc  text not null,
  active              boolean not null default true,
  ends_at             timestamptz not null,
  created_at          timestamptz not null default now()
);
create index giveaways_by_address on giveaways (address, created_at desc);

create table giveaway_claims (
  id           bigserial primary key,
  giveaway_id  text not null references giveaways (id),
  wallet       text not null,
  -- A share is held from before it is sent. The row goes away only when the money certainly did not move.
  status       text not null default 'sending' check (status in ('sending', 'sent')),
  hash         text,
  max_time     bigint,
  at           timestamptz not null default now(),
  unique (giveaway_id, wallet)
);
