-- Staff can resolve a deposit by hand (sent back, matched elsewhere, dust) and leave a note.
alter table stellar_deposits drop constraint stellar_deposits_status_check;
alter table stellar_deposits add constraint stellar_deposits_status_check check (status in ('forwarding', 'forwarded', 'unmatched', 'failed', 'resolved'));
alter table stellar_deposits add column staff_note text;

-- Klyro wallets that are staff: they sign in to Admin with their passkey instead of the token.
create table staff_wallets (
  address   text primary key,
  added_at  timestamptz not null default now()
);
