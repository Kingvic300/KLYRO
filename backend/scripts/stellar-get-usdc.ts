/**
 * Testnet helper: gives the paymaster a USDC trustline and buys USDC with XLM on the testnet DEX,
 * so tests can pay bills and fees in USDC.  npx tsx scripts/stellar-get-usdc.ts [usdc amount]
 */
import { execFileSync } from 'node:child_process'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

const kp = Keypair.fromSecret(process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', 'klyro-testnet'], { encoding: 'utf8' }).trim())
const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
const h = new Horizon.Server('https://horizon-testnet.stellar.org')
const want = process.argv[2] ?? '50'
const acct = await h.loadAccount(kp.publicKey())
const has = acct.balances.find((b) => 'asset_code' in b && b.asset_code === 'USDC')
const paths = await h.strictReceivePaths([Asset.native()], usdc, want).call()
if (!paths.records.length) throw new Error('No XLM->USDC path on the testnet DEX right now.')
const cost = paths.records[0].source_amount
console.log(`buying ${want} USDC for about ${cost} XLM`)
const b = new TransactionBuilder(acct, { fee: '1000', networkPassphrase: Networks.TESTNET })
if (!has) b.addOperation(Operation.changeTrust({ asset: usdc }))
b.addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: (Number(cost) * 1.1).toFixed(7), destination: kp.publicKey(), destAsset: usdc, destAmount: want, path: [] }))
const tx = b.setTimeout(60).build()
tx.sign(kp)
const r = await h.submitTransaction(tx)
const after = (await h.loadAccount(kp.publicKey())).balances.find((x) => 'asset_code' in x && x.asset_code === 'USDC')
console.log('ok', r.hash, 'USDC balance', after?.balance)
