/**
 * Klyro Admin console: read-only browsing of every table staff need, through an allowlist.
 * Each resource names the exact columns it returns, so secrets (key hashes, webhook secrets,
 * session keys, NIN hashes, OTP hashes, push keys) never leave the server. Identifiers come only
 * from this file; every value from a request is a bound parameter.
 */
import type { Ctx } from '../../configuration/context'
import { bad, notFound } from '../../exception/errors'
import { WALLET_NAME, whoIs } from './who'

export interface Resource {
  label: string
  group: string
  /** FROM clause, with joins. */
  from: string
  /** Output key → SQL expression. The first entries are the list columns the console shows. */
  cols: Record<string, string>
  /** Text expressions matched by ?q= (case-insensitive substring). */
  search: string[]
  /** Exact-match filters: query name → SQL expression. Facets (distinct values) are listed for these. */
  filters?: Record<string, string>
  /** Wallet column, for ?address= and links to the user page. */
  address?: string
  /** Time column for ordering and ?from= / ?to=. */
  time: string
  /** Primary key expression, for ?id=. */
  id: string
}

const r = (x: Resource) => x

export const RESOURCES = {
  /* ------------------------------------------------------------ people */
  users: r({
    label: 'Users',
    group: 'People',
    from: `stellar_accounts a
      left join lateral (select name from stellar_usernames u where u.address = a.address order by u.created_at desc limit 1) u on true
      left join stellar_emails e on e.address = a.address
      left join lateral (select phone from stellar_phones p where p.address = a.address and p.verified_at is not null limit 1) p on true
      left join kyc k on k.address = a.address
      left join stellar_fees_owed f on f.address = a.address
      left join lateral (select nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') as name from linq_customers l where l.address = a.address) o on true`,
    cols: {
      address: 'a.address',
      // The owner's name: from their NIN check, else the one they gave to buy with naira.
      name: "coalesce(nullif(trim(concat_ws(' ', k.first_name, k.last_name)), ''), o.name)",
      username: 'u.name',
      wallet_name: WALLET_NAME,
      email: 'e.email',
      phone: 'p.phone',
      nin_last4: 'k.nin_last4',
      network: 'a.network',
      fees_owed_usdc: 'f.usdc',
      referred_by: 'a.referred_by',
      came_through: '(select d.name from dev_apps d where d.id = a.app_id)',
      email_verified_at: 'e.verified_at',
      nin_verified_at: 'k.nin_at',
      created_at: 'a.created_at',
      last_active_at: '(select max(ev.at) from stellar_events ev where ev.address = a.address)',
      locked: 'exists (select 1 from wallet_locks wl where wl.address = a.address)',
    },
    search: ['a.address', "coalesce(nullif(trim(concat_ws(' ', k.first_name, k.last_name)), ''), o.name)", 'u.name', WALLET_NAME, 'e.email', 'p.phone'],
    filters: {
      network: 'a.network',
      email_checked: '(e.verified_at is not null)::text',
      nin_checked: '(k.nin_at is not null)::text',
      owes_fees: '(coalesce(f.usdc::numeric, 0) > 0)::text',
      locked: '(exists (select 1 from wallet_locks wl where wl.address = a.address))::text',
    },
    address: 'a.address',
    time: 'a.created_at',
    id: 'a.address',
  }),
  app_wallets: r({
    label: 'Wallets from apps',
    group: 'Developers',
    from: `stellar_accounts a join dev_apps d on d.id = a.app_id
      left join lateral (select name from stellar_usernames u where u.address = a.address order by u.created_at desc limit 1) u on true
      left join kyc k on k.address = a.address`,
    cols: {
      created_at: 'a.created_at',
      address: 'a.address',
      name: "nullif(trim(concat_ws(' ', k.first_name, k.last_name)), '')",
      username: 'u.name',
      wallet_name: WALLET_NAME,
      app: 'd.name',
      last_active_at: '(select max(ev.at) from stellar_events ev where ev.address = a.address)',
      app_id: 'a.app_id',
      developer: 'd.owner',
    },
    search: ['a.address', 'u.name', WALLET_NAME, 'd.name', "concat_ws(' ', k.first_name, k.last_name)"],
    filters: { app: 'd.name', app_id: 'a.app_id', developer: 'd.owner' },
    address: 'a.address',
    time: 'a.created_at',
    id: 'a.address',
  }),
  devices: r({
    label: 'Devices',
    group: 'People',
    from: 'stellar_devices',
    cols: { address: 'address', label: 'label', credential_id: 'credential_id', added_at: 'added_at', last_used_at: 'last_used_at', removed_at: 'removed_at' },
    search: ['address', 'label', 'credential_id'],
    address: 'address',
    time: 'added_at',
    id: 'credential_id',
  }),
  usernames: r({
    label: 'Klyro IDs',
    group: 'People',
    from: 'stellar_usernames',
    cols: { name: 'name', address: 'address', tier: 'tier', status: 'status', networks: "array_to_string(networks, ', ')", renewal_usdc: 'renewal_usdc', expires_at: "nullif(expires_at, 'infinity')", created_at: 'created_at', updated_at: 'updated_at' },
    search: ['name', 'address'],
    filters: { tier: 'tier', status: 'status' },
    address: 'address',
    time: 'created_at',
    id: 'name',
  }),
  emails: r({
    label: 'Emails',
    group: 'People',
    from: 'stellar_emails',
    cols: { email: 'email', address: 'address', verified_at: 'verified_at', created_at: 'created_at' },
    search: ['email', 'address'],
    address: 'address',
    time: 'created_at',
    id: 'address',
  }),
  phones: r({
    label: 'Phones',
    group: 'People',
    from: 'stellar_phones',
    cols: { phone: 'phone', address: 'address', verified_at: 'verified_at' },
    search: ['phone', 'address'],
    address: 'address',
    time: 'verified_at',
    id: 'phone',
  }),
  nin: r({
    label: 'NIN checks',
    group: 'People',
    from: 'linq_customers c left join kyc k on k.address = c.address',
    cols: {
      address: 'c.address',
      first_name: 'c.first_name',
      last_name: 'c.last_name',
      email: 'c.email',
      phone: 'c.phone',
      nin_last4: 'k.nin_last4',
      bank_account_name: 'c.bank_account_name',
      name_match: 'c.name_match',
      flagged_at: 'c.flagged_at',
      bank_name: 'c.bank_name',
      account_last4: 'c.account_last4',
      verified_at: 'c.verified_at',
      customer_ref: 'c.customer_ref',
      created_at: 'c.created_at',
      updated_at: 'c.updated_at',
    },
    search: ['c.address', 'c.first_name', 'c.last_name', 'c.email', 'c.phone', 'c.customer_ref', 'c.bank_account_name'],
    filters: { name_match: 'c.name_match::text' },
    address: 'c.address',
    time: 'c.created_at',
    id: 'c.address',
  }),
  fees_owed: r({
    label: 'Fees owed',
    group: 'People',
    from: 'stellar_fees_owed',
    cols: { address: 'address', usdc: 'usdc', updated_at: 'updated_at' },
    search: ['address'],
    address: 'address',
    time: 'updated_at',
    id: 'address',
  }),
  push: r({
    label: 'Push subscriptions',
    group: 'People',
    from: 'stellar_push_subscriptions',
    cols: { address: 'address', device: 'device', endpoint: 'endpoint', created_at: 'created_at' },
    search: ['address', 'device'],
    address: 'address',
    time: 'created_at',
    id: 'endpoint',
  }),

  /* ------------------------------------------------------------ money */
  events: r({
    label: 'Activity',
    group: 'Money',
    from: 'stellar_events',
    cols: { id: 'id', at: 'at', address: 'address', kind: 'kind', title: 'title', status: 'status', tx_hash: 'tx_hash', detail: 'detail' },
    search: ['title', 'tx_hash', 'address'],
    filters: { kind: 'kind', status: 'status' },
    address: 'address',
    time: 'at',
    id: 'id::text',
  }),
  incoming: r({
    label: 'Incoming payments',
    group: 'Money',
    from: 'stellar_incoming',
    cols: { at: 'at', address: 'address', asset: 'asset', amount: 'amount', from_address: 'from_address', tx: 'tx' },
    search: ['address', 'from_address', 'tx'],
    filters: { asset: 'asset' },
    address: 'address',
    time: 'at',
    id: 'tx',
  }),
  payments: r({
    label: 'Payment requests',
    group: 'Money',
    from: 'payment_requests',
    cols: {
      id: 'id',
      to_address: 'to_address',
      asset: 'asset',
      amount: 'amount',
      status: 'status',
      payer_address: 'payer_address',
      app_id: 'app_id',
      memo: 'memo',
      paid_amount: 'paid_amount',
      klyro_fee: 'klyro_fee',
      fee_paid_by: 'fee_paid_by',
      refunded_amount: 'refunded_amount',
      paid_tx: 'paid_tx',
      paid_by: 'paid_by',
      webhook_url: 'webhook_url',
      metadata: 'metadata',
      network: 'network',
      created_at: 'created_at',
      expires_at: 'expires_at',
      paid_at: 'paid_at',
      declined_at: 'declined_at',
    },
    search: ['id', 'to_address', 'payer_address', 'memo', 'paid_tx', 'app_id'],
    filters: { status: 'status', asset: 'asset', app_id: 'app_id' },
    address: 'to_address',
    time: 'created_at',
    id: 'id',
  }),
  deposits: r({
    label: 'Deposits',
    group: 'Money',
    from: 'stellar_deposits',
    cols: { op_id: 'op_id', created_at: 'created_at', status: 'status', asset: 'asset', amount: 'amount', memo: 'memo', address: 'address', from_address: 'from_address', tx_hash: 'tx_hash', forward_tx: 'forward_tx', error: 'error', staff_note: 'staff_note', updated_at: 'updated_at' },
    search: ['op_id', 'tx_hash', 'from_address', 'memo', 'address'],
    filters: { status: 'status', asset: 'asset' },
    address: 'address',
    time: 'created_at',
    id: 'op_id',
  }),
  support: r({
    label: 'Support',
    group: 'People',
    from: 'support_threads',
    cols: { id: 'id', created_at: 'created_at', updated_at: 'updated_at', status: 'status', last_from: 'last_from', subject: 'subject', address: 'address' },
    search: ['id', 'subject', 'address'],
    address: 'address',
    time: 'updated_at',
    id: 'id',
    filters: { status: 'status', last_from: 'last_from' },
  }),
  disputes: r({
    label: 'Disputes',
    group: 'Money',
    from: 'transaction_disputes',
    cols: {
      priority: 'priority',
      assignee: 'assignee', id: 'id', created_at: 'created_at', status: 'status', reason: 'reason', address: 'address', tx_hash: 'tx_hash', details: 'details', answer: 'answer', answered_by: 'answered_by', answered_at: 'answered_at' },
    search: ['id', 'tx_hash', 'address', 'details'],
    filters: { status: 'status', priority: 'priority', assignee: 'assignee', reason: 'reason' },
    address: 'address',
    time: 'created_at',
    id: 'id',
  }),
  links: r({
    label: 'Claim links',
    group: 'Money',
    from: `(select key, wallet, sender, 'sui' as chain, asset, amount, note, status, claimed_to, claim_tx, created_at, updated_at from sui_links
      union all select key, wallet, sender, network, case when asset = 'USDC' then asset when network like 'monad%' then 'MON' when network = 'injective' then 'INJ' else 'ETH' end, amount, note, status, claimed_to, claim_tx, created_at, updated_at from evm_links) l`,
    cols: { created_at: 'created_at', status: 'status', amount: 'amount', asset: 'asset', chain: 'chain', wallet: 'wallet', claimed_to: 'claimed_to', claim_tx: 'claim_tx', note: 'note', sender: 'sender', link_key: 'key', updated_at: 'updated_at' },
    search: ['wallet', 'sender', 'claimed_to', 'claim_tx', 'key', 'note'],
    filters: { status: 'status', chain: 'chain', asset: 'asset' },
    address: 'wallet',
    time: 'created_at',
    id: 'key',
  }),
  giveaways: r({
    label: 'Giveaways',
    group: 'Money',
    from: `(select g.id, g.address, g.asset, g.share, g.shares, g.note, g.ends_at, g.created_at, c.taken, c.sending,
        case when c.taken >= g.shares then 'finished' when not g.active then 'cancelled' when g.ends_at <= now() then 'ended' else 'open' end as status
      from giveaways g left join lateral (select count(*)::int as taken, count(*) filter (where status = 'sending')::int as sending from giveaway_claims where giveaway_id = g.id) c on true) g`,
    cols: { created_at: 'created_at', status: 'status', share: 'share', asset: 'asset', taken: "taken || ' of ' || shares", address: 'address', total: '(share::numeric * shares)::text', sending: 'sending', note: 'note', ends_at: 'ends_at', id: 'id' },
    search: ['id', 'address', 'note'],
    filters: { status: 'status', asset: 'asset' },
    address: 'address',
    time: 'created_at',
    id: 'id',
  }),
  recurring: r({
    label: 'Recurring payments',
    group: 'Money',
    from: 'stellar_recurring',
    cols: { id: 'id', address: 'address', to_address: 'to_address', asset: 'asset', amount: 'amount', every_secs: 'every_secs', label: 'label', active: 'active', runs: 'runs', next_at: 'next_at', ends_at: 'ends_at', last_tx: 'last_tx', last_error: 'last_error', created_at: 'created_at' },
    search: ['id::text', 'address', 'to_address', 'label'],
    filters: { active: 'active::text', asset: 'asset' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),
  bridge: r({
    label: 'Cross-chain',
    group: 'Money',
    from: 'bridge_orders',
    cols: {
      id: 'id',
      address: 'address',
      status: 'status',
      asset: 'asset',
      amount_in: 'amount_in',
      dest_symbol: 'dest_symbol',
      dest_chain: 'dest_chain',
      amount_out: 'amount_out',
      recipient: 'recipient',
      fee: 'fee',
      deposit_tx: 'deposit_tx',
      dest_tx: 'dest_tx',
      refund_amount: 'refund_amount',
      refund_tx: 'refund_tx',
      error: 'error',
      network: 'network',
      created_at: 'created_at',
      updated_at: 'updated_at',
    },
    search: ['id::text', 'address', 'recipient', 'deposit_tx', 'dest_tx'],
    filters: { status: 'status', dest_chain: 'dest_chain' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),
  activations: r({
    label: 'Account activations',
    group: 'Money',
    from: 'account_activations',
    cols: { id: 'id', address: 'address', recipient: 'recipient', amount: 'amount', status: 'status', created_tx: 'created_tx', refund_tx: 'refund_tx', error: 'error', network: 'network', expires_at: 'expires_at', created_at: 'created_at', updated_at: 'updated_at' },
    search: ['id', 'address', 'recipient'],
    filters: { status: 'status' },
    address: 'address',
    time: 'created_at',
    id: 'id',
  }),
  gno_desk_orders: r({
    label: 'GNOT orders',
    group: 'Money',
    from: 'gno_desk_orders',
    cols: { id: 'id', side: 'side', address: 'address', gno_address: 'gno_address', usdc_units: 'usdc_units::text', ugnot: 'ugnot::text', price_usd: 'price_usd', status: 'status', deposit_tx: 'deposit_tx', gno_tx: 'gno_tx', stellar_tx: 'stellar_tx', error: 'error', created_at: 'created_at', updated_at: 'updated_at' },
    search: ['id', 'address', 'gno_address'],
    filters: { status: 'status', side: 'side' },
    address: 'address',
    time: 'created_at',
    id: 'id',
  }),
  username_events: r({
    label: 'Klyro ID changes',
    group: 'People',
    from: 'username_events',
    cols: { id: 'id::text', name: 'name', address: 'address', action: 'action', detail: 'detail::text', by_staff: 'by_staff', at: 'at' },
    search: ['name', 'address'],
    filters: { action: 'action' },
    address: 'address',
    time: 'at',
    id: 'id::text',
  }),
  username_orders: r({
    label: 'Username orders',
    group: 'Money',
    from: 'username_orders',
    cols: { id: 'id', name: 'name', address: 'address', kind: 'kind', months: 'months', price_usdc: 'price_usdc', status: 'status', paid_by: 'paid_by', refund_tx: 'refund_tx', error: 'error', created_at: 'created_at', updated_at: 'updated_at' },
    search: ['id::text', 'name', 'address'],
    filters: { status: 'status', kind: 'kind' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),

  /* ------------------------------------------------------------ naira */
  naira_profiles: r({
    label: 'Naira profiles',
    group: 'Naira',
    from: 'naira_profiles',
    cols: {
      address: 'address',
      full_name: 'full_name',
      id_name: 'id_name',
      name_match: 'name_match',
      flagged_at: 'flagged_at',
      id_type: 'id_type',
      id_last4: 'id_last4',
      refund_bank: 'refund_bank',
      refund_last4: 'refund_last4',
      created_at: 'created_at',
      updated_at: 'updated_at',
    },
    search: ['address', 'full_name', 'id_name'],
    filters: { name_match: 'name_match::text', id_type: 'id_type' },
    address: 'address',
    time: 'created_at',
    id: 'address',
  }),
  onramp: r({
    label: 'Naira purchases',
    group: 'Naira',
    from: 'onramp_orders',
    cols: {
      id: 'id',
      address: 'address',
      status: 'status',
      amount_ngn: 'amount_ngn',
      amount_usdc: 'amount_usdc',
      deliver_usdc: 'deliver_usdc',
      fee_usdc: 'fee_usdc',
      rate: 'rate',
      linq_status: 'linq_status',
      linq_order_id: 'linq_order_id',
      pay_bank: 'pay_bank',
      pay_account: 'pay_account',
      pay_account_name: 'pay_account_name',
      linq_fee_ngn: 'linq_fee_ngn',
      received_tx: 'received_tx',
      delivered_tx: 'delivered_tx',
      error: 'error',
      app_id: 'app_id',
      app_customer_ref: 'app_customer_ref',
      metadata: 'metadata',
      expires_at: 'expires_at',
      created_at: 'created_at',
      updated_at: 'updated_at',
    },
    search: ['id::text', 'address', 'linq_order_id', 'app_id', 'app_customer_ref'],
    filters: { status: 'status', app_id: 'app_id' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),
  cashout: r({
    label: 'Naira cash-outs',
    group: 'Naira',
    from: 'cashout_orders',
    cols: {
      id: 'id',
      address: 'address',
      status: 'status',
      amount_ngn: 'amount_ngn',
      amount_usdc: 'amount_usdc',
      fee_usdc: 'fee_usdc',
      rate: 'rate',
      bank_name: 'bank_name',
      account_name: 'account_name',
      account_last4: 'account_last4',
      linq_status: 'linq_status',
      linq_order_id: 'linq_order_id',
      paid_ngn: 'paid_ngn',
      deposit_tx: 'deposit_tx',
      refund_amount: 'refund_amount',
      refund_tx: 'refund_tx',
      error: 'error',
      via_app_id: 'via_app_id',
      app_id: 'app_id',
      app_customer_ref: 'app_customer_ref',
      metadata: 'metadata',
      deadline: 'deadline',
      created_at: 'created_at',
      updated_at: 'updated_at',
    },
    search: ['id::text', 'address', 'linq_order_id', 'account_name', 'app_id', 'app_customer_ref'],
    filters: { status: 'status', via_app_id: 'via_app_id', app_id: 'app_id' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),
  bills: r({
    label: 'Bills',
    group: 'Naira',
    from: 'bill_orders',
    cols: {
      id: 'id',
      address: 'address',
      app_id: 'app_id',
      app_customer_ref: 'app_customer_ref',
      category: 'category',
      product_name: 'product_name',
      customer_id: 'customer_id',
      amount_ngn: 'amount_ngn',
      amount_usdc: 'amount_usdc',
      status: 'status',
      token: 'token',
      provider_ref: 'provider_ref',
      paid_by: 'paid_by',
      refund_tx: 'refund_tx',
      error: 'error',
      created_at: 'created_at',
      updated_at: 'updated_at',
    },
    search: ['id::text', 'address', 'customer_id', 'product_name', 'provider_ref'],
    filters: { status: 'status', category: 'category', app_id: 'app_id' },
    address: 'address',
    time: 'created_at',
    id: 'id::text',
  }),
  payouts: r({
    label: 'App payouts',
    group: 'Naira',
    from: 'klyro_payouts',
    cols: { id: 'id', app_id: 'app_id', to_address: 'to_address', username: 'username', asset: 'asset', amount: 'amount', status: 'status', customer_ref: 'customer_ref', deposit_tx: 'deposit_tx', delivered_tx: 'delivered_tx', refund_tx: 'refund_tx', error: 'error', metadata: 'metadata', network: 'network', expires_at: 'expires_at', created_at: 'created_at', updated_at: 'updated_at' },
    search: ['id::text', 'app_id', 'to_address', 'username', 'customer_ref'],
    filters: { status: 'status', app_id: 'app_id', asset: 'asset' },
    address: 'to_address',
    time: 'created_at',
    id: 'id::text',
  }),
  connect_customers: r({
    label: 'App naira customers',
    group: 'Naira',
    // People a developer registered for naira. They pay inside that app and have no Klyro wallet.
    from: `connect_naira_customers c join dev_apps d on d.id = c.app_id
      left join lateral (
        select count(*)::int as n, max(o.at) as last, coalesce(sum(o.ngn) filter (where o.done), 0)::text as ngn from (
          select created_at as at, amount_ngn::numeric as ngn, status = 'delivered' as done from onramp_orders where app_id = c.app_id and app_customer_ref = c.customer_ref
          union all select created_at, amount_ngn::numeric, status = 'success' from cashout_orders where app_id = c.app_id and app_customer_ref = c.customer_ref
          union all select created_at, amount_ngn::numeric, status = 'delivered' from bill_orders where app_id = c.app_id and app_customer_ref = c.customer_ref
        ) o) o on true`,
    cols: {
      created_at: 'c.created_at',
      first_name: 'c.first_name',
      last_name: 'c.last_name',
      app: 'd.name',
      verified_at: 'c.verified_at',
      orders: 'o.n',
      completed_ngn: 'o.ngn',
      last_order_at: 'o.last',
      email: 'c.email',
      phone: 'c.phone',
      customer_ref: 'c.customer_ref',
      linq_ref: 'coalesce(c.shared_ref, c.linq_ref)',
      app_id: 'c.app_id',
      developer: 'd.owner',
    },
    search: ['c.app_id', 'd.name', 'c.customer_ref', 'c.first_name', 'c.last_name', 'c.email', 'c.phone'],
    filters: { app: 'd.name', app_id: 'c.app_id', developer: 'd.owner' },
    time: 'c.created_at',
    id: "c.app_id || ':' || c.customer_ref",
  }),
  rates: r({
    label: 'Naira rates',
    group: 'Naira',
    from: 'ngn_rates',
    cols: { day: 'day', rate: 'rate', source: 'source', updated_at: 'updated_at' },
    search: ['source'],
    time: 'day',
    id: 'day::text',
  }),
  provider_events: r({
    label: 'Provider webhooks',
    group: 'Naira',
    from: 'webhook_events',
    cols: { received_at: 'received_at', provider: 'provider', event_id: 'event_id', order_ref: 'order_ref' },
    search: ['event_id', 'order_ref'],
    filters: { provider: 'provider' },
    time: 'received_at',
    id: "provider || ':' || event_id",
  }),

  /* ------------------------------------------------------------ developers */
  merchants: r({
    label: 'Merchants',
    group: 'Developers',
    from: 'merchants',
    cols: { id: 'id', name: 'name', category: 'category', status: 'status', address: 'address', owner: 'owner', website: 'website', note: 'note', created_at: 'created_at' },
    search: ['id::text', 'name', 'address', 'owner', 'website'],
    filters: { status: 'status', category: 'category' },
    address: 'owner',
    time: 'created_at',
    id: 'id::text',
  }),
  dev_requests: r({
    label: 'Access requests',
    group: 'Developers',
    from: 'dev_access_requests',
    cols: { id: 'id', name: 'name', company: 'company', email: 'email', status: 'status', website: 'website', volume: 'volume', use_case: 'use_case', note: 'note', redeemed_by: 'redeemed_by', created_at: 'created_at', reviewed_at: 'reviewed_at', redeemed_at: 'redeemed_at' },
    search: ['id::text', 'name', 'company', 'email', 'website'],
    filters: { status: 'status' },
    time: 'created_at',
    id: 'id::text',
  }),
  dev_accounts: r({
    label: 'Developer accounts',
    group: 'Developers',
    from: 'dev_accounts d left join dev_balances b on b.owner = d.address',
    cols: { address: 'd.address', company: 'd.company', balance_usd: 'b.usd', topup_memo: 'b.topup_memo', approved_at: 'd.approved_at', request_id: 'd.request_id' },
    search: ['d.address', 'd.company'],
    address: 'd.address',
    time: 'd.approved_at',
    id: 'd.address',
  }),
  apps: r({
    label: 'Apps',
    group: 'Developers',
    from: 'dev_apps',
    cols: { id: 'id', name: 'name', owner: 'owner', key_prefix: 'key_prefix', read_key_prefix: 'read_key_prefix', settlement_address: 'settlement_address', fee_paid_by: 'fee_paid_by', webhook_url: 'webhook_url', origins: 'origins', revoked_at: 'revoked_at', created_at: 'created_at' },
    search: ['id', 'name', 'owner', 'key_prefix'],
    address: 'owner',
    time: 'created_at',
    id: 'id',
  }),
  usage: r({
    label: 'API usage',
    group: 'Developers',
    from: 'dev_usage',
    cols: { day: 'day', app_id: 'app_id', metric: 'metric', count: 'count', amount: 'amount' },
    search: ['app_id', 'metric'],
    filters: { app_id: 'app_id', metric: 'metric' },
    time: 'day',
    id: "app_id || ':' || day || ':' || metric",
  }),
  topups: r({
    label: 'Developer top-ups',
    group: 'Developers',
    from: 'dev_topups',
    cols: { created_at: 'created_at', owner: 'owner', usd: 'usd', tx_hash: 'tx_hash', op_id: 'op_id' },
    search: ['owner', 'tx_hash'],
    address: 'owner',
    time: 'created_at',
    id: 'op_id',
  }),
  webhooks: r({
    label: 'Webhook deliveries',
    group: 'Developers',
    from: 'webhook_deliveries',
    cols: { id: 'id', created_at: 'created_at', event: 'event', url: 'url', status: 'status', attempts: 'attempts', last_error: 'last_error', next_at: 'next_at', payload: 'payload' },
    search: ['id::text', 'url', 'event'],
    filters: { status: 'status', event: 'event' },
    time: 'created_at',
    id: 'id::text',
  }),

  /* ------------------------------------------------------------ system */
  notifications: r({
    label: 'Notifications',
    group: 'System',
    from: 'notifications',
    cols: { id: 'id', created_at: 'created_at', kind: 'kind', channel: 'channel', status: 'status', attempts: 'attempts', last_error: 'last_error', sent_at: 'sent_at', account_id: 'account_id', data: 'data' },
    search: ['id::text', 'kind', 'dedupe_key'],
    filters: { status: 'status', channel: 'channel', kind: 'kind' },
    time: 'created_at',
    id: 'id::text',
  }),
  audit: r({
    label: 'Audit log',
    group: 'System',
    from: 'audit_log',
    cols: { id: 'id', at: 'at', actor: 'actor', action: 'action', target: 'target', network: 'network', detail: 'detail' },
    search: ['actor', 'action', 'target', "detail->>'email'"],
    filters: { action: 'action' },
    address: 'target',
    time: 'at',
    id: 'id::text',
  }),
  staff: r({
    label: 'Staff',
    group: 'System',
    from: 'staff_emails',
    cols: { email: 'email', added_by: 'added_by', added_at: 'added_at' },
    search: ['email', 'added_by'],
    time: 'added_at',
    id: 'email',
  }),

  /* ------------------------------------------------------------ solana (earlier version) */
  sol_accounts: r({
    label: 'Solana accounts',
    group: 'Solana',
    from: 'accounts',
    cols: { id: 'id', address: 'address', vault: 'vault', network: 'network', program_id: 'program_id', verified_at: 'verified_at', created_at: 'created_at' },
    search: ['address', 'vault'],
    filters: { network: 'network' },
    time: 'created_at',
    id: 'id::text',
  }),
  relay_jobs: r({
    label: 'Relay jobs',
    group: 'Solana',
    from: 'relay_jobs',
    cols: { id: 'id', created_at: 'created_at', account_id: 'account_id', kind: 'kind', action_type: 'action_type', status: 'status', signature: 'signature', fee_lamports: 'fee_lamports', error: 'error', error_code: 'error_code', attempts: 'attempts', network: 'network', confirmed_at: 'confirmed_at' },
    search: ['id::text', 'signature', 'error'],
    filters: { status: 'status', kind: 'kind', network: 'network' },
    time: 'created_at',
    id: 'id::text',
  }),
  recoveries: r({
    label: 'Recoveries',
    group: 'Solana',
    from: 'recovery_requests',
    cols: { id: 'id', created_at: 'created_at', account_id: 'account_id', kind: 'kind', status: 'status', approvals: 'approvals', threshold: 'threshold', executable_at: 'executable_at', error: 'error', network: 'network' },
    search: ['id::text'],
    filters: { status: 'status', kind: 'kind' },
    time: 'created_at',
    id: 'id::text',
  }),
  sponsors: r({
    label: 'Sponsors',
    group: 'Solana',
    from: 'sponsors',
    cols: { id: 'id', name: 'name', enabled: 'enabled', is_default: 'is_default', max_fee_lamports: 'max_fee_lamports', daily_tx_per_user: 'daily_tx_per_user', daily_tx_per_app: 'daily_tx_per_app', daily_lamports_per_app: 'daily_lamports_per_app', created_at: 'created_at' },
    search: ['name'],
    time: 'created_at',
    id: 'id::text',
  }),
} satisfies Record<string, Resource>

export type ResourceKey = keyof typeof RESOURCES
const isKey = (k: string): k is ResourceKey => Object.hasOwn(RESOURCES, k)

/** The column that holds the wallet, when the resource shows one. */
const walletColumn = (x: Resource) => (x.address ? (Object.entries(x.cols).find(([, v]) => v === x.address)?.[0] ?? null) : null)
/** Whether rows get a `who`: every resource tied to a wallet, except the two that already list people by name. */
const named = (key: string, x: Resource) => !!walletColumn(x) && key !== 'users' && key !== 'app_wallets'
/** `who` goes right before the wallet. */
const withWho = (columns: string[], wallet: string) => columns.flatMap((c) => (c === wallet ? ['who', c] : [c]))

/** What the console needs to draw its menu and tables. */
export function catalog() {
  return Object.entries(RESOURCES).map(([key, x]: [string, Resource]) => ({
    key,
    label: x.label,
    group: x.group,
    columns: named(key, x) ? withWho(Object.keys(x.cols), walletColumn(x)!) : Object.keys(x.cols),
    filters: Object.keys(x.filters ?? {}),
    address: walletColumn(x),
    time: Object.entries(x.cols).find(([, v]) => v === x.time)?.[0] ?? null,
  }))
}

export interface BrowseQuery {
  q?: string
  address?: string
  id?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
  sort?: 'asc' | 'desc'
  filters?: Record<string, string>
}

export async function browse(ctx: Ctx, key: string, s: BrowseQuery) {
  if (!isKey(key)) throw notFound('No such resource.')
  const x: Resource = RESOURCES[key]
  const where: string[] = []
  const args: unknown[] = []
  const arg = (v: unknown) => {
    args.push(v)
    return `$${args.length}`
  }
  if (s.q?.trim()) {
    const p = arg(`%${s.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    where.push(`(${x.search.map((c) => `${c}::text ilike ${p}`).join(' or ')})`)
  }
  if (s.address) {
    if (!x.address) throw bad('This resource is not tied to a wallet.')
    where.push(`${x.address} = ${arg(s.address)}`)
  }
  if (s.id) where.push(`${x.id} = ${arg(s.id)}`)
  for (const [k, v] of Object.entries(s.filters ?? {})) {
    const col = x.filters?.[k]
    if (!col) throw bad(`Unknown filter: ${k}`)
    where.push(v === '(none)' ? `${col} is null` : `${col}::text = ${arg(v)}`)
  }
  if (s.from) where.push(`${x.time} >= ${arg(s.from)}::timestamptz`)
  if (s.to) where.push(`${x.time} < ${arg(s.to)}::timestamptz`)
  const w = where.length ? `where ${where.join(' and ')}` : ''
  const limit = Math.min(Math.max(s.limit ?? 50, 1), 200)
  const offset = Math.max(s.offset ?? 0, 0)
  const select = Object.entries(x.cols)
    .map(([k, v]) => `${v} as "${k}"`)
    .join(', ')
  const [rows, total] = await Promise.all([
    ctx.db.query(`select ${select} from ${x.from} ${w} order by ${x.time} ${s.sort === 'asc' ? 'asc' : 'desc'} nulls last limit ${limit} offset ${offset}`, args),
    ctx.db.query(`select count(*)::int as n from ${x.from} ${w}`, args),
  ])
  let items = rows.rows as Record<string, unknown>[]
  if (named(key, x)) {
    const wallet = walletColumn(x)!
    // Only orders an app opened for its customer are about someone other than the wallet on them.
    const who = await whoIs(ctx, items.map((r) => ({ address: r[wallet], ...('app_customer_ref' in x.cols ? { app_id: r.app_id, app_customer_ref: r.app_customer_ref } : {}) })))
    items = items.map((r, i) => Object.fromEntries(Object.entries(r).flatMap(([k, v]) => (k === wallet ? [['who', who[i]], [k, v]] : [[k, v]]))))
  }
  return { items, total: total.rows[0]?.n ?? 0, limit, offset }
}

/** Distinct values of each filter column, for the console's filter menus. */
export async function facets(ctx: Ctx, key: string) {
  if (!isKey(key)) throw notFound('No such resource.')
  const x: Resource = RESOURCES[key]
  const out: Record<string, { value: string | null; n: number }[]> = {}
  for (const [k, col] of Object.entries(x.filters ?? {})) {
    const { rows } = await ctx.db.query(`select ${col}::text as value, count(*)::int as n from ${x.from} group by 1 order by 2 desc limit 40`)
    out[k] = rows
  }
  return out
}

/** Every count the console's user page shows, one query per table. */
export async function userSummary(ctx: Ctx, address: string) {
  const a = (await ctx.db.query(`select ${Object.entries(RESOURCES.users.cols).map(([k, v]) => `${v} as "${k}"`).join(', ')} from ${RESOURCES.users.from} where a.address = $1`, [address])).rows[0]
  if (!a) throw notFound('No Klyro wallet with that address.')
  const counts: Record<string, number> = {}
  for (const [key, x] of Object.entries(RESOURCES) as [string, Resource][]) {
    if (!x.address || key === 'users') continue
    counts[key] = (await ctx.db.query(`select count(*)::int as n from ${x.from} where ${x.address} = $1`, [address])).rows[0].n
  }
  return { account: a, counts }
}

/** Daily series for the overview charts. */
export async function stats(ctx: Ctx, days: number) {
  const d = Math.min(Math.max(days, 7), 180)
  const series = async (sql: string) => (await ctx.db.query(sql, [d])).rows as { day: string; n: number; v?: string }[]
  const span = `(select d::date as g from generate_series((now() at time zone 'utc')::date - ($1::int - 1), (now() at time zone 'utc')::date, interval '1 day') d) s`
  const [wallets, transfers, onramp, cashout, payments] = await Promise.all([
    series(`select s.g::text as day, count(a.address)::int as n from ${span} left join stellar_accounts a on (a.created_at at time zone 'utc')::date = s.g group by s.g order by s.g`),
    series(`select s.g::text as day, count(e.id)::int as n from ${span} left join stellar_events e on (e.at at time zone 'utc')::date = s.g and e.kind = 'transfer' and e.status = 'confirmed' group by s.g order by s.g`),
    series(`select s.g::text as day, count(o.id)::int as n, coalesce(sum(o.amount_ngn::numeric) filter (where o.status = 'delivered'), 0)::text as v from ${span} left join onramp_orders o on (o.created_at at time zone 'utc')::date = s.g group by s.g order by s.g`),
    series(`select s.g::text as day, count(o.id)::int as n, coalesce(sum(o.amount_ngn::numeric) filter (where o.status = 'success'), 0)::text as v from ${span} left join cashout_orders o on (o.created_at at time zone 'utc')::date = s.g group by s.g order by s.g`),
    series(`select s.g::text as day, count(p.id)::int as n, coalesce(sum(p.paid_amount::numeric) filter (where p.status = 'paid'), 0)::text as v from ${span} left join payment_requests p on (p.created_at at time zone 'utc')::date = s.g group by s.g order by s.g`),
  ])
  return { days: d, wallets, transfers, onramp, cashout, payments }
}

/** Growth, activity, retention and the first-use funnel, all from recorded wallets and events. */
export async function analytics(ctx: Ctx) {
  const rows = async (sql: string) => (await ctx.db.query(sql)).rows
  // A wallet "sent" when it has a confirmed transfer, bill, cash-out or bridge event.
  const sent = `e.kind in ('transfer', 'swap', 'bill', 'cashout', 'bridge') and e.status = 'confirmed'`
  const [active, cohorts, funnel, assets, bills] = await Promise.all([
    rows(`select to_char(w.g, 'YYYY-MM-DD') as day, count(distinct e.wallet)::int as n
            from generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '1 week') w(g)
            left join all_events e on e.at >= w.g and e.at < w.g + interval '1 week' and ${sent}
           group by w.g order by w.g`),
    rows(`with c as (select address, date_trunc('week', created_at) as week from stellar_accounts where created_at >= date_trunc('week', now()) - interval '7 weeks'),
               a as (select distinct c.week, c.address, (extract(epoch from date_trunc('week', e.at) - c.week) / 604800)::int as k from c join all_events e on e.wallet = c.address and ${sent})
          select to_char(c.week, 'YYYY-MM-DD') as week, count(distinct c.address)::int as size,
                 coalesce((select json_object_agg(k, n) from (select k, count(*)::int as n from a where a.week = c.week group by k) x), '{}'::json) as kept
            from c group by c.week order by c.week`),
    rows(`select count(*)::int as wallets,
                 count(*) filter (where exists (select 1 from stellar_incoming i where i.address = a.address))::int as received,
                 count(*) filter (where exists (select 1 from all_events e where e.wallet = a.address and ${sent}))::int as sent
            from stellar_accounts a`),
    rows(`select asset, count(*)::int as n, sum(amount::numeric)::text as total from stellar_incoming where at > now() - interval '30 days' group by asset order by n desc`),
    rows(`select status, count(*)::int as n from bill_orders where created_at > now() - interval '30 days' group by status order by n desc`),
  ])
  return {
    active,
    cohorts: cohorts.map((c) => ({ week: c.week, size: c.size, kept: c.kept as Record<string, number> })),
    funnel: funnel[0],
    assets,
    bills,
  }
}

/** Database, cache and configuration, without secrets. */
export async function system(ctx: Ctx) {
  const t0 = Date.now()
  const db = await ctx.db.query('select now() as now, pg_database_size(current_database())::bigint as bytes, version() as version').then((r) => ({ ok: true, ms: Date.now() - t0, ...r.rows[0] }), (e: Error) => ({ ok: false, error: e.message }))
  const t1 = Date.now()
  const redis = await ctx.redis.ping().then(() => ({ ok: true, ms: Date.now() - t1 }), (e: Error) => ({ ok: false, error: e.message }))
  const tables = (await ctx.db.query(`select relname as name, n_live_tup::bigint as rows from pg_stat_user_tables order by n_live_tup desc`)).rows
  const migrations = (await ctx.db.query('select name, applied_at from schema_migrations order by name desc')).rows
  const c = ctx.cfg
  return {
    db,
    redis,
    tables,
    migrations,
    config: {
      env: c.NODE_ENV,
      serverless: !!c.SERVERLESS,
      stellarNetwork: c.STELLAR_NETWORK ?? null,
      solanaNetworks: Object.keys(c.networks),
      bills: c.BILLS_PROVIDER,
      email: c.EMAIL_PROVIDER,
      linq: !!c.LINQ_ENABLED,
      paymasterSigner: c.PAYMASTER_SIGNER,
      guardianSigner: c.GUARDIAN_SIGNER,
      sponsoredPerDay: c.STELLAR_SPONSORED_PER_DAY,
      createPerIpPerDay: c.STELLAR_CREATE_PER_IP_PER_DAY,
      corsOrigins: c.CORS_ALLOWED_ORIGINS,
      adminOrigins: c.ADMIN_ORIGINS,
    },
  }
}
