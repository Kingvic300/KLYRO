-- The naira rate Klyro used, one row per day (the last one seen that day), so the rate chart
-- still has a history when the market price service is unavailable.
create table ngn_rates (
  day        date primary key,
  rate       numeric not null,
  source     text not null,
  updated_at timestamptz not null default now()
);
