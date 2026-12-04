-- The Klyro face a wallet picked for itself. `variant` picks one of the faces drawn from its
-- address (0, the default, is not stored). Public: anyone paying this wallet sees the same face.
create table stellar_avatars (
  address     text primary key,
  variant     integer not null check (variant between 1 and 9999),
  updated_at  timestamptz not null default now()
);
