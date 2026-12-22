-- Public payment links (/pay/victor), for people paying a Klyro ID from any wallet.
-- link_open: the owner lets anyone with the link see the addresses the ID stands for on its other networks. The Stellar
-- address was always public, so the link works for it either way.
alter table stellar_usernames add column link_open boolean not null default false;
-- via_link: a one-time deposit address made by someone paying a link, not by the wallet's owner.
alter table bridge_in_orders add column via_link boolean not null default false;
create index bridge_in_via_link on bridge_in_orders (created_at) where via_link and status = 'awaiting_deposit';

-- Opening or closing the link is a change to the ID, so it goes in its history.
alter table username_events drop constraint username_events_action_check;
alter table username_events add constraint username_events_action_check check (action in ('claimed', 'changed', 'bought', 'renewed', 'released', 'networks', 'link', 'suspended', 'restored'));
