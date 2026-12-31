#!/usr/bin/env python3
"""Writes the endpoint methods of every SDK here from one table, so no language falls behind.

Edit CALLS, run `python3 sdks/generate.py`, and commit the result. `--check` fails when a file is out of date.
Each SDK file keeps its own hand-written client; only the lines between the BEGIN and END markers are replaced.
"""
import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
C = '/v1/connect'

# name, HTTP method, path ({x} is a path argument), 'body' | 'query' | 'filter' (optional customerRef, and `before` for the next page) | None, what it does
CALLS = [
    ('create_payment_request', 'POST', f'{C}/payment-requests', 'body', 'Asks someone with a Klyro account for USDC or XLM. Send them to `url`.'),
    ('get_payment_request', 'GET', f'{C}/payment-requests/{{id}}', None, 'One payment request and whether it was paid.'),
    ('find_payment_requests', 'GET', f'{C}/payment-requests', 'query', 'The requests a transaction paid: query `paidTx`.'),
    ('refund_payment_request', 'POST', f'{C}/payment-requests/{{id}}/refunds', 'body', 'Refunds a paid request: fund `deposit` and Klyro delivers it.'),
    ('list_refunds', 'GET', f'{C}/payment-requests/{{id}}/refunds', None, 'The refunds of one payment request.'),
    ('get_cashout', 'GET', f'{C}/cashouts/{{id}}', None, 'A cash-out your app opened in the Klyro popup.'),
    ('lookup_account', 'GET', f'{C}/accounts/{{address}}', None, 'Whether an address or username is a Klyro account, and what it can receive.'),
    ('create_klyro_payout', 'POST', f'{C}/payouts/klyro', 'body', 'Pays a Klyro user: fund `deposit` and Klyro delivers it.'),
    ('get_klyro_payout', 'GET', f'{C}/payouts/klyro/{{id}}', None, 'One payout to a Klyro user.'),
    ('list_klyro_payouts', 'GET', f'{C}/payouts/klyro', 'filter', 'Your payouts to Klyro users.'),
    ('networks', 'GET', f'{C}/networks', None, 'Every network Klyro runs, and what each can do now.'),
    ('transfer_assets', 'GET', f'{C}/transfers/assets', None, 'Every coin that can be sent on its own network now.'),
    ('create_transfer', 'POST', f'{C}/transfers', 'body', 'An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`.'),
    ('get_transfer', 'GET', f'{C}/transfers/{{chain}}/{{hash}}', None, 'What a transaction did: its `state`, whether it is `final`, and who `received` what.'),
    ('create_receive', 'POST', f'{C}/receives', 'body', 'Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`.'),
    ('get_receive', 'GET', f'{C}/receives/{{id}}', None, 'One receive request.'),
    ('list_receives', 'GET', f'{C}/receives', 'filter', 'Your receive requests.'),
    ('submit_receive_payment', 'POST', f'{C}/receives/{{id}}/paid', 'body', 'Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final.'),
    ('cancel_receive', 'POST', f'{C}/receives/{{id}}/cancel', None, 'Stops a receive request nobody has paid.'),
    ('swap_assets', 'GET', f'{C}/swaps/assets', None, 'Every coin that can be swapped now.'),
    ('quote_swap', 'POST', f'{C}/swaps/quote', 'body', 'What a swap would deliver. Opens nothing.'),
    ('create_swap', 'POST', f'{C}/swaps', 'body', 'Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account.'),
    ('get_swap', 'GET', f'{C}/swaps/{{id}}', None, 'One swap.'),
    ('list_swaps', 'GET', f'{C}/swaps', 'filter', 'Your swaps.'),
    ('submit_swap_deposit', 'POST', f'{C}/swaps/{{id}}/deposit', 'body', 'Names the transaction that paid (`txHash`). Optional.'),
    ('cancel_swap', 'POST', f'{C}/swaps/{{id}}/cancel', None, 'Stops a swap nobody has paid.'),
    ('bill_products', 'GET', f'{C}/bills/products', 'query', 'What can be bought: query `category` (airtime, data, electricity or cable).'),
    ('verify_bill_customer', 'POST', f'{C}/bills/verify', 'body', 'The name on a meter or smartcard: `productId`, `customerId`.'),
    ('create_bill', 'POST', f'{C}/bills', 'body', 'Opens a bill. The user approves `pay`, or you fund `deposit`.'),
    ('get_bill', 'GET', f'{C}/bills/{{id}}', None, 'One bill, with its ways to pay while it is open.'),
    ('list_bills', 'GET', f'{C}/bills', 'filter', 'Your bills.'),
    ('cancel_bill', 'POST', f'{C}/bills/{{id}}/cancel', None, 'Stops a bill nobody has paid.'),
    ('create_schedule', 'POST', f'{C}/schedules', 'body', 'Proposes a payment that repeats. The user approves it once in the Klyro popup.'),
    ('get_schedule', 'GET', f'{C}/schedules/{{id}}', None, 'One schedule and what it has paid.'),
    ('list_schedules', 'GET', f'{C}/schedules', 'filter', 'Your schedules.'),
    ('cancel_schedule', 'POST', f'{C}/schedules/{{id}}/cancel', None, 'Stops a schedule: no more payments go out.'),
    ('account_balance', 'GET', f'{C}/accounts/{{address}}/balance', None, 'The balance of an account its owner shared with your app.'),
    ('account_networks', 'GET', f'{C}/accounts/{{address}}/networks', None, 'Its address and balance on every network, if its owner agreed to show them all.'),
    ('account_history', 'GET', f'{C}/accounts/{{address}}/history', 'query', 'Its payments, newest first: query `before`, `limit`.'),
    ('naira_rate', 'GET', f'{C}/naira/rate', None, "Naira per USDC now, Klyro's fee and the limits."),
    ('naira_networks', 'GET', f'{C}/naira/networks', None, 'Every network and coin a naira order can be delivered as.'),
    ('quote_naira_order', 'GET', f'{C}/naira/quote', 'query', 'What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`.'),
    ('verify_naira_customer', 'POST', f'{C}/naira/customers', 'body', 'Registers one of your users and checks their NIN, once.'),
    ('get_naira_customer', 'GET', f'{C}/naira/customers/{{customerRef}}', None, 'Whether a user is verified.'),
    ('create_naira_order', 'POST', f'{C}/naira/orders', 'body', 'Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account.'),
    ('get_naira_order', 'GET', f'{C}/naira/orders/{{id}}', None, 'One naira order.'),
    ('list_naira_orders', 'GET', f'{C}/naira/orders', 'filter', 'Your naira orders.'),
    ('naira_banks', 'GET', f'{C}/naira/banks', None, 'Banks Klyro can pay out to.'),
    ('verify_bank', 'POST', f'{C}/naira/verify-bank', 'body', 'The name on a bank account. Show it to your user before paying out.'),
    ('create_naira_payout', 'POST', f'{C}/naira/payouts', 'body', 'Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`.'),
    ('naira_payout_networks', 'GET', f'{C}/naira/payouts/networks', None, 'Every coin on every network a naira payout can be paid with.'),
    ('quote_naira_payout', 'POST', f'{C}/naira/payouts/quote', 'body', 'What cashing out the coin in `from` would pay into a bank.'),
    ('get_naira_payout', 'GET', f'{C}/naira/payouts/{{id}}', None, 'One naira payout.'),
    ('cancel_naira_payout', 'POST', f'{C}/naira/payouts/{{id}}/cancel', 'body', 'Calls off a payout opened with `from` whose coin was not sent. Send an empty body.'),
    ('list_naira_payouts', 'GET', f'{C}/naira/payouts', 'filter', 'Your naira payouts.'),
    ('verify_message', 'POST', f'{C}/verify-message', 'body', "Checks a message signed with a Klyro account's passkey."),
    ('bridge_routes', 'GET', '/v1/bridge/routes', None, 'Every pair of chains USDC can move between.'),
    ('quote_bridge', 'POST', '/v1/bridge/quote', 'body', 'What moving USDC between two chains costs, and what arrives.'),
    ('prepare_bridge_transfer', 'POST', '/v1/bridge/transfers', 'body', "Unsigned transactions for the sender's own wallet. Moves nothing."),
    ('bridge_status', 'GET', '/v1/bridge/transfers/{chain}/{id}', None, 'Where a transfer is: the chain it left and the hash of its burn, or its `follow` values.'),
    ('claim_bridge_transfer', 'POST', '/v1/bridge/transfers/{chain}/{id}/claim', 'body', 'The unsigned last step of a transfer that is waiting to be claimed.'),
]


def camel(s):
    h, *t = s.split('_')
    return h + ''.join(x.title() for x in t)


def snake(s):
    return re.sub(r'([A-Z])', lambda m: '_' + m[1].lower(), s)


def pascal(s):
    return ''.join(x.title() for x in s.split('_'))


def parts(path):
    """The path as literals and arguments, in order."""
    return [(x[1:-1], True) if x.startswith('{') else (x, False) for x in re.split(r'(\{\w+\})', path) if x]


def python(n, m, p, k, d):
    a = [snake(x) for x, v in parts(p) if v]
    sig = a + {'body': ['body: dict'], 'query': ['query: dict'], 'filter': ['customer_ref: Optional[str] = None', 'before: Optional[str] = None'], None: []}[k]
    path = "f'" + ''.join('{_seg(' + snake(x) + ')}' if v else x for x, v in parts(p)) + "'" if a else f"'{p}'"
    extra = {'body': ', body=body', 'query': ', query=query', 'filter': ", query={'customerRef': customer_ref, 'before': before}", None: ''}[k]
    return f"""    def {n}(self, {', '.join([*(x if ':' in x else x + ': str' for x in sig)])}) -> dict:
        \"\"\"{d}\"\"\"
        return self.request('{m}', {path}{extra})
""".replace('self, )', 'self)')


def go(n, m, p, k, d):
    a = [x for x, v in parts(p) if v]
    sig = ['ctx context.Context', *(x + ' string' for x in a), *{'body': ['body Params'], 'query': ['query Params'], 'filter': ['customerRef string', 'before ...string'], None: []}[k]]
    path = '+'.join(f'url.PathEscape({x})' if v else f'"{x}"' for x, v in parts(p))
    body, query = ('body' if k == 'body' else 'nil'), {'query': 'query', 'filter': 'page(customerRef, before)'}.get(k, 'nil')
    return f"""// {pascal(n)}: {d[0].lower() + d[1:] if not d.startswith(('Klyro',)) else d}
func (c *Client) {pascal(n)}({', '.join(sig)}) (Result, error) {{
	return c.Request(ctx, "{m}", {path}, {query}, {body})
}}
"""


def php(n, m, p, k, d):
    a = [x for x, v in parts(p) if v]
    sig = [*('string $' + x for x in a), *{'body': ['array $body'], 'query': ['array $query'], 'filter': ['?string $customerRef = null', '?string $before = null'], None: []}[k]]
    path = ' . '.join(f'rawurlencode(${x})' if v else f"'{x}'" for x, v in parts(p))
    extra = {'body': ', [], $body', 'query': ', $query', 'filter': ", ['customerRef' => $customerRef, 'before' => $before]", None: ''}[k]
    return f"""    /** {d} */
    public function {camel(n)}({', '.join(sig)}): array
    {{
        return $this->request('{m}', {path}{extra});
    }}
"""


def ruby(n, m, p, k, d):
    a = [snake(x) for x, v in parts(p) if v]
    sig = a + {'body': ['body'], 'query': ['query'], 'filter': ['customer_ref = nil', 'before = nil'], None: []}[k]
    path = '"' + ''.join('#{seg(' + snake(x) + ')}' if v else x for x, v in parts(p)) + '"' if a else f"'{p}'"
    extra = {'body': ', body: body', 'query': ', query: query', 'filter': ", query: { 'customerRef' => customer_ref, 'before' => before }", None: ''}[k]
    return f"""    # {d}
    def {n}{'(' + ', '.join(sig) + ')' if sig else ''}
      request('{m}', {path}{extra})
    end
"""


def java(n, m, p, k, d):
    a = [x for x, v in parts(p) if v]
    path = ' + '.join(f'seg({x})' if v else f'"{x}"' for x, v in parts(p))
    one = lambda sig, q, b, doc=d: f"""    /** {doc} */
    public JsonObject {camel(n)}({', '.join(['String ' + x for x in a] + sig)}) {{
        return request("{m}", {path}, {q}, {b});
    }}
"""
    if k == 'body':
        return one(['Map<String, ?> body'], 'null', 'body')
    if k == 'query':
        return one(['Map<String, ?> query'], 'query', 'null')
    if k == 'filter':
        return one([], 'null', 'null') + '\n' + one(['String customerRef'], 'Map.of("customerRef", customerRef)', 'null', d[:-1] + ' for one of your users.') + '\n' + one(['String customerRef', 'String before'], 'page(customerRef, before)', 'null', d[:-1] + ', the next page: `before` is the id of the last one you have. `customerRef` may be null.')
    return one([], 'null', 'null')


def dotnet(n, m, p, k, d):
    a = [x for x, v in parts(p) if v]
    sig = [*('string ' + x for x in a), *{'body': ['object body'], 'query': ['IDictionary<string, string?> query'], 'filter': ['string? customerRef = null', 'string? before = null'], None: []}[k], 'CancellationToken cancel = default']
    path = '$"' + ''.join('{Seg(' + x + ')}' if v else x for x, v in parts(p)) + '"' if a else f'"{p}"'
    q = {'query': 'query', 'filter': 'new Dictionary<string, string?> { ["customerRef"] = customerRef, ["before"] = before }'}.get(k, 'null')
    doc = d.replace('&', '&amp;').replace('<', '&lt;')
    return f"""    /// <summary>{doc}</summary>
    public Task<JsonObject> {pascal(n)}Async({', '.join(sig)}) =>
        RequestAsync("{m}", {path}, {q}, {'body' if k == 'body' else 'null'}, cancel);
"""


FILES = {
    'python/src/klyro/__init__.py': python,
    'go/klyro.go': go,
    'php/src/Klyro.php': php,
    'ruby/lib/klyro.rb': ruby,
    'java/src/main/java/io/github/kingvic300/klyro/Klyro.java': java,
    'dotnet/src/Klyro.cs': dotnet,
}

stale = []
for name, emit in FILES.items():
    f = HERE / name
    old = f.read_text()
    new, n = re.subn(r'([^\n]*BEGIN GENERATED[^\n]*\n).*?(\n[^\n]*END GENERATED)', lambda m: m[1] + '\n'.join(emit(*c) for c in CALLS).rstrip('\n') + ('\n' if emit is go else '') + m[2], old, flags=re.S)
    assert n == 1, f'{name}: markers not found'
    if new != old:
        stale.append(name)
        if '--check' not in sys.argv:
            f.write_text(new)
print(('out of date: ' if '--check' in sys.argv else 'wrote: ') + (', '.join(stale) or 'nothing'))
sys.exit(1 if stale and '--check' in sys.argv else 0)
