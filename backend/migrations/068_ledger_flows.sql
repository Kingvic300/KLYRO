-- Books for bridges, money received from other chains, wallet moves and app payouts.
alter table ledger_journals drop constraint ledger_journals_source_check;
alter table ledger_journals add constraint ledger_journals_source_check check (source in ('cashout', 'onramp', 'bill', 'cctp', 'bridge', 'bridge_in', 'move', 'payout'));
create trigger bridge_orders_ledger after insert or update on bridge_orders for each row execute function ledger_enqueue('bridge');
create trigger bridge_in_orders_ledger after insert or update on bridge_in_orders for each row execute function ledger_enqueue('bridge_in');
create trigger wallet_moves_ledger after insert or update on wallet_moves for each row execute function ledger_enqueue('move');
create trigger klyro_payouts_ledger after insert or update on klyro_payouts for each row execute function ledger_enqueue('payout');
insert into ledger_outbox (source, source_id)
  select 'bridge', id from bridge_orders union all select 'bridge_in', id from bridge_in_orders
  union all select 'move', id from wallet_moves union all select 'payout', id from klyro_payouts
on conflict do nothing;
