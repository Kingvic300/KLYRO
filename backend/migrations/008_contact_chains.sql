-- Contacts on any chain Klyro supports, not only Solana.
alter table contacts add column chain text not null default 'solana'
  check (chain in ('solana', 'stellar', 'ethereum', 'base', 'starknet', 'sui'));
