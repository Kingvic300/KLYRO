# frozen_string_literal: true

require 'json'
require 'net/http'
require 'openssl'
require 'uri'

# Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.
# Every call returns the API's JSON as a Hash. Keep the API key on your server.
module Klyro
  VERSION = '0.1.0'

  # Klyro refused a call, or could not be reached (status 0, code 'network'). After a network error the call may still have
  # gone through: send it again with the same idempotencyKey.
  class Error < StandardError
    attr_reader :status, :code

    def initialize(status, code, message)
      super(message)
      @status = status
      @code = code
    end
  end

  # True when the X-Klyro-Signature header matches the raw body. Check it before you parse the body.
  def self.verify_webhook(raw_body, header, secret, tolerance_secs: 300)
    parts = header.to_s.split(',').to_h { |p| k, v = p.split('=', 2); [k, v.to_s] }
    t = parts['t'].to_s
    return false unless t.match?(/\A\d+\z/) && (Time.now.to_i - t.to_i).abs <= tolerance_secs

    want = OpenSSL::HMAC.hexdigest('SHA256', secret, "#{t}.".b + raw_body.b)
    OpenSSL.secure_compare(want, parts['v1'].to_s)
  end

  class Client
    # The key can be left out for the bridge calls, which need none.
    def initialize(api_key = nil, api_url: 'https://api.klyro.usestakesync.xyz', timeout: 30)
      @key = api_key
      @api = api_url.chomp('/')
      @timeout = timeout
    end

    # Keeps the key out of logs.
    def inspect = "#<Klyro::Client #{@api}>"

    # Any route, for one this version has no method for.
    def request(method, path, query: {}, body: nil)
      uri = URI(@api + path)
      q = query.compact
      uri.query = URI.encode_www_form(q) unless q.empty?
      req = Net::HTTP.const_get(method.capitalize).new(uri, 'content-type' => 'application/json', 'user-agent' => "klyro-ruby/#{VERSION}")
      req['x-klyro-key'] = @key if @key
      req.body = JSON.generate(body || {}) unless method == 'GET'
      res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https', open_timeout: @timeout, read_timeout: @timeout, max_retries: 0) { |h| h.request(req) }
      json = begin
        JSON.parse(res.body.to_s)
      rescue JSON::ParserError
        nil
      end
      unless res.is_a?(Net::HTTPSuccess)
        json = {} unless json.is_a?(Hash)
        raise Error.new(res.code.to_i, json['code'] || 'error', json['error'] || "Klyro answered #{res.code}")
      end
      raise Error.new(0, 'network', 'Klyro sent an answer that is not JSON.') if json.nil?

      json
    rescue SystemCallError, SocketError, IOError, Timeout::Error, OpenSSL::SSL::SSLError => e
      raise Error.new(0, 'network', "Could not reach Klyro: #{e.message}")
    end

    # BEGIN GENERATED (sdks/generate.py)
    # Asks someone with a Klyro account for USDC or XLM. Send them to `url`.
    def create_payment_request(body)
      request('POST', '/v1/connect/payment-requests', body: body)
    end

    # One payment request and whether it was paid.
    def get_payment_request(id)
      request('GET', "/v1/connect/payment-requests/#{seg(id)}")
    end

    # The requests a transaction paid: query `paidTx`.
    def find_payment_requests(query)
      request('GET', '/v1/connect/payment-requests', query: query)
    end

    # Refunds a paid request: fund `deposit` and Klyro delivers it.
    def refund_payment_request(id, body)
      request('POST', "/v1/connect/payment-requests/#{seg(id)}/refunds", body: body)
    end

    # The refunds of one payment request.
    def list_refunds(id)
      request('GET', "/v1/connect/payment-requests/#{seg(id)}/refunds")
    end

    # A cash-out your app opened in the Klyro popup.
    def get_cashout(id)
      request('GET', "/v1/connect/cashouts/#{seg(id)}")
    end

    # Whether an address or username is a Klyro account, and what it can receive.
    def lookup_account(address)
      request('GET', "/v1/connect/accounts/#{seg(address)}")
    end

    # Pays a Klyro user: fund `deposit` and Klyro delivers it.
    def create_klyro_payout(body)
      request('POST', '/v1/connect/payouts/klyro', body: body)
    end

    # One payout to a Klyro user.
    def get_klyro_payout(id)
      request('GET', "/v1/connect/payouts/klyro/#{seg(id)}")
    end

    # Your payouts to Klyro users.
    def list_klyro_payouts(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/payouts/klyro', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Every network Klyro runs, and what each can do now.
    def networks
      request('GET', '/v1/connect/networks')
    end

    # Every coin that can be sent on its own network now.
    def transfer_assets
      request('GET', '/v1/connect/transfers/assets')
    end

    # An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`.
    def create_transfer(body)
      request('POST', '/v1/connect/transfers', body: body)
    end

    # What a transaction did: its `state`, whether it is `final`, and who `received` what.
    def get_transfer(chain, hash)
      request('GET', "/v1/connect/transfers/#{seg(chain)}/#{seg(hash)}")
    end

    # Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`.
    def create_receive(body)
      request('POST', '/v1/connect/receives', body: body)
    end

    # One receive request.
    def get_receive(id)
      request('GET', "/v1/connect/receives/#{seg(id)}")
    end

    # Your receive requests.
    def list_receives(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/receives', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final.
    def submit_receive_payment(id, body)
      request('POST', "/v1/connect/receives/#{seg(id)}/paid", body: body)
    end

    # Stops a receive request nobody has paid.
    def cancel_receive(id)
      request('POST', "/v1/connect/receives/#{seg(id)}/cancel")
    end

    # Every coin that can be swapped now.
    def swap_assets
      request('GET', '/v1/connect/swaps/assets')
    end

    # What a swap would deliver. Opens nothing.
    def quote_swap(body)
      request('POST', '/v1/connect/swaps/quote', body: body)
    end

    # Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account.
    def create_swap(body)
      request('POST', '/v1/connect/swaps', body: body)
    end

    # One swap.
    def get_swap(id)
      request('GET', "/v1/connect/swaps/#{seg(id)}")
    end

    # Your swaps.
    def list_swaps(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/swaps', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Names the transaction that paid (`txHash`). Optional.
    def submit_swap_deposit(id, body)
      request('POST', "/v1/connect/swaps/#{seg(id)}/deposit", body: body)
    end

    # Stops a swap nobody has paid.
    def cancel_swap(id)
      request('POST', "/v1/connect/swaps/#{seg(id)}/cancel")
    end

    # What can be bought: query `category` (airtime, data, electricity or cable).
    def bill_products(query)
      request('GET', '/v1/connect/bills/products', query: query)
    end

    # The name on a meter or smartcard: `productId`, `customerId`.
    def verify_bill_customer(body)
      request('POST', '/v1/connect/bills/verify', body: body)
    end

    # Opens a bill. The user approves `pay`, or you fund `deposit`.
    def create_bill(body)
      request('POST', '/v1/connect/bills', body: body)
    end

    # One bill, with its ways to pay while it is open.
    def get_bill(id)
      request('GET', "/v1/connect/bills/#{seg(id)}")
    end

    # Your bills.
    def list_bills(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/bills', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Stops a bill nobody has paid.
    def cancel_bill(id)
      request('POST', "/v1/connect/bills/#{seg(id)}/cancel")
    end

    # Proposes a payment that repeats. The user approves it once in the Klyro popup.
    def create_schedule(body)
      request('POST', '/v1/connect/schedules', body: body)
    end

    # One schedule and what it has paid.
    def get_schedule(id)
      request('GET', "/v1/connect/schedules/#{seg(id)}")
    end

    # Your schedules.
    def list_schedules(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/schedules', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Stops a schedule: no more payments go out.
    def cancel_schedule(id)
      request('POST', "/v1/connect/schedules/#{seg(id)}/cancel")
    end

    # The balance of an account its owner shared with your app.
    def account_balance(address)
      request('GET', "/v1/connect/accounts/#{seg(address)}/balance")
    end

    # Its address and balance on every network, if its owner agreed to show them all.
    def account_networks(address)
      request('GET', "/v1/connect/accounts/#{seg(address)}/networks")
    end

    # Its payments, newest first: query `before`, `limit`.
    def account_history(address, query)
      request('GET', "/v1/connect/accounts/#{seg(address)}/history", query: query)
    end

    # Naira per USDC now, Klyro's fee and the limits.
    def naira_rate
      request('GET', '/v1/connect/naira/rate')
    end

    # Every network and coin a naira order can be delivered as.
    def naira_networks
      request('GET', '/v1/connect/naira/networks')
    end

    # What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`.
    def quote_naira_order(query)
      request('GET', '/v1/connect/naira/quote', query: query)
    end

    # Registers one of your users and checks their NIN, once.
    def verify_naira_customer(body)
      request('POST', '/v1/connect/naira/customers', body: body)
    end

    # Whether a user is verified.
    def get_naira_customer(customer_ref)
      request('GET', "/v1/connect/naira/customers/#{seg(customer_ref)}")
    end

    # Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account.
    def create_naira_order(body)
      request('POST', '/v1/connect/naira/orders', body: body)
    end

    # One naira order.
    def get_naira_order(id)
      request('GET', "/v1/connect/naira/orders/#{seg(id)}")
    end

    # Your naira orders.
    def list_naira_orders(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/naira/orders', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Banks Klyro can pay out to.
    def naira_banks
      request('GET', '/v1/connect/naira/banks')
    end

    # The name on a bank account. Show it to your user before paying out.
    def verify_bank(body)
      request('POST', '/v1/connect/naira/verify-bank', body: body)
    end

    # Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`.
    def create_naira_payout(body)
      request('POST', '/v1/connect/naira/payouts', body: body)
    end

    # Every coin on every network a naira payout can be paid with.
    def naira_payout_networks
      request('GET', '/v1/connect/naira/payouts/networks')
    end

    # What cashing out the coin in `from` would pay into a bank.
    def quote_naira_payout(body)
      request('POST', '/v1/connect/naira/payouts/quote', body: body)
    end

    # One naira payout.
    def get_naira_payout(id)
      request('GET', "/v1/connect/naira/payouts/#{seg(id)}")
    end

    # Calls off a payout opened with `from` whose coin was not sent. Send an empty body.
    def cancel_naira_payout(id, body)
      request('POST', "/v1/connect/naira/payouts/#{seg(id)}/cancel", body: body)
    end

    # Your naira payouts.
    def list_naira_payouts(customer_ref = nil, before = nil)
      request('GET', '/v1/connect/naira/payouts', query: { 'customerRef' => customer_ref, 'before' => before })
    end

    # Checks a message signed with a Klyro account's passkey.
    def verify_message(body)
      request('POST', '/v1/connect/verify-message', body: body)
    end

    # Every pair of chains USDC can move between.
    def bridge_routes
      request('GET', '/v1/bridge/routes')
    end

    # What moving USDC between two chains costs, and what arrives.
    def quote_bridge(body)
      request('POST', '/v1/bridge/quote', body: body)
    end

    # Unsigned transactions for the sender's own wallet. Moves nothing.
    def prepare_bridge_transfer(body)
      request('POST', '/v1/bridge/transfers', body: body)
    end

    # Where a transfer is: the chain it left and the hash of its burn, or its `follow` values.
    def bridge_status(chain, id)
      request('GET', "/v1/bridge/transfers/#{seg(chain)}/#{seg(id)}")
    end

    # The unsigned last step of a transfer that is waiting to be claimed.
    def claim_bridge_transfer(chain, id, body)
      request('POST', "/v1/bridge/transfers/#{seg(chain)}/#{seg(id)}/claim", body: body)
    end
    # END GENERATED

    private

    def seg(value) = URI.encode_www_form_component(value.to_s).gsub('+', '%20')
  end
end
