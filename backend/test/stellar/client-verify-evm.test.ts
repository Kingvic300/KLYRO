/**
 * The client-side EVM check (@klyro/sdk/verify/evm) against operations shaped like the server's
 * (transferCall, ownerSync, executeBatch), and against what a compromised server might build instead.
 */
import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { encodeFunctionData, parseAbi, parseUnits, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { CCTP_EVM, CCTP_STELLAR_DOMAIN, CCTP_STELLAR_FORWARDER, cctpBurnCalls, cctpContractBytes32, cctpForwarderHook, checkEvmBurn, checkEvmOwners, checkEvmSend, checkEvmSwapBurn, checkEvmKyberSwap, checkKyberSwap, KYBER_USDC, EVM_DEX, EVM_USDT, KYBER_NATIVE, KYBER_ROUTER, kyberSwapCalls, swapToUsdcCall } from '@klyro/sdk/verify/evm'
import { addressOwner, ownerSync, transferCall, WALLET_ABI, type EvmNet } from '../../src/gateway/evm-wallet'

const addr = (c: string) => `0x${c.repeat(40)}` as Address
const me = addr('1')
const bob = addr('2')
const fees = addr('3')
const mallory = addr('9')
const n = { usdc: addr('4') } as EvmNet
const owner = (c: string) => `0x${c.repeat(128)}` as Hex

type Call = { to: Address; value: bigint; data: Hex }
function prepared(calls: Call[], paymaster: Hex = `${addr('5')}aa`, chainId = 8453, gasPrice = 1n, tip = gasPrice) {
  const callData = encodeFunctionData({ abi: WALLET_ABI, functionName: 'executeBatch', args: [calls.map((c) => ({ target: c.to, value: c.value, data: c.data }))] })
  const op = { sender: me, nonce: 0n, initCode: '0x' as Hex, callData, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: gasPrice, maxPriorityFeePerGas: tip, paymasterAndData: paymaster, signature: '0x' as Hex }
  const challenge = getUserOperationHash({ chainId, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op })
  return { op: Object.fromEntries(Object.entries(op).map(([k, v]) => [k, String(v)])), challenge }
}
const usdc = (to: Address, x: string) => transferCall(n, 'USDC', to, parseUnits(x, 6))
const asked = { chainId: 8453, to: bob, asset: 'USDC' as const, amount: '10', native: 'ETH', usdc: n.usdc, fee: '0.05', owners: [owner('a'), owner('b')] }
const check = (calls: Call[], more: object = {}, paymaster?: Hex) => () => checkEvmSend({ ...asked, ...prepared(calls, paymaster), ...more })
const good = [usdc(bob, '10'), usdc(fees, '0.05')]

describe('checkEvmSend', () => {
  it('accepts the payment and fee, with the wallet’s own passkey added', () => {
    expect(check(good)).not.toThrow()
    expect(check([...ownerSync(me, [owner('a')], [owner('a'), owner('b')], owner('a')), ...good])).not.toThrow()
    expect(check([transferCall(n, 'native', bob, parseUnits('1', 18)), transferCall(n, 'native', fees, parseUnits('0.001', 18))], { asset: 'native', amount: '1', fee: '0.001' })).not.toThrow()
  })
  it('refuses another recipient, amount, extra payment or fee', () => {
    expect(check([usdc(mallory, '10'), usdc(fees, '0.05')])).toThrow(/different/)
    expect(check([usdc(bob, '11'), usdc(fees, '0.05')])).toThrow(/different/)
    expect(check([...good, usdc(mallory, '1')])).toThrow(/exactly/)
    expect(check([usdc(bob, '10'), usdc(fees, '5')])).toThrow(/fee/)
    expect(check([usdc(bob, '10'), usdc(fees, '30')], { fee: '30' })).toThrow(/too high/)
  })
  it('takes USDT only from Tether’s own contract on that network, and never mixes it with USDC', () => {
    const net = { usdc: n.usdc, usdt: EVM_USDT[8453], name: 'Base' } as EvmNet
    const usdt = (to: Address, x: string) => transferCall(net, 'USDT', to, parseUnits(x, 6))
    const pay = [usdt(bob, '10'), usdt(fees, '0.05')]
    const as = { asset: 'USDT' as const }
    expect(check(pay, as)).not.toThrow()
    // Paid in one, said to be the other; a fee in the other; a token the server made up; a network without it.
    expect(check(pay)).toThrow(/other than USDC/)
    expect(check(good, as)).toThrow(/other than USDT/)
    expect(check([pay[0]!, usdc(fees, '0.05')], as)).toThrow(/other than USDT/)
    expect(check([usdt(bob, '10'), usdt(fees, '30')], { ...as, fee: '30' })).toThrow(/too high/)
    expect(check([usdt(mallory, '10'), usdt(fees, '0.05')], as)).toThrow(/different/)
    const fake = { ...net, usdt: mallory }
    expect(check([transferCall(fake, 'USDT', bob, 10_000_000n), transferCall(fake, 'USDT', fees, 50_000n)], as)).toThrow(/other than USDT/)
    expect(() => checkEvmSend({ ...asked, ...as, chainId: 1776, ...prepared(pay, undefined, 1776) })).toThrow(/other than USDT/)
    expect(() => transferCall({ usdc: n.usdc, name: 'Injective' } as EvmNet, 'USDT', bob, 1n)).toThrow(/not on Injective/)
  })
  it('refuses a stranger’s passkey, losing your own, a swapped hash or self-paid gas', () => {
    expect(check([...ownerSync(me, [owner('a')], [owner('a'), owner('c')], owner('a')), ...good])).toThrow(/not yours/)
    expect(check([...ownerSync(me, [owner('a'), owner('b')], [owner('a')], owner('a')), ...good])).toThrow(/removes/)
    expect(check(good, { challenge: `0x${'0'.repeat(64)}` })).toThrow(/does not match/)
    expect(check(good, {}, '0x')).toThrow(/gas/)
  })
  it('takes no paymaster only at a gas price of zero, and still checks everything else', () => {
    const bare = (calls: Call[], price: bigint, tip = price, paymaster: Hex = '0x') => () => checkEvmSend({ ...asked, ...prepared(calls, paymaster, 8453, price, tip) })
    expect(bare(good, 0n)).not.toThrow()
    expect(bare(good, 1n)).toThrow(/gas from your wallet/)
    expect(bare(good, 0n, 1n)).toThrow(/gas from your wallet/)
    expect(bare(good, 0n, 0n, `0x${'0'.repeat(40)}`)).toThrow(/gas from your wallet/)
    expect(bare([usdc(mallory, '10'), usdc(fees, '0.05')], 0n)).toThrow(/different/)
    expect(bare([...good, usdc(mallory, '1')], 0n)).toThrow(/exactly/)
  })
})

describe('checkEvmOwners (the recovery code)', () => {
  const code = addr('6')
  const base = { chainId: 8453, sender: me, owners: [owner('a'), owner('b')], fee: '0.05', feeAsset: 'USDC' as const, native: 'ETH', usdc: n.usdc }
  const own = (calls: Call[], more: object = {}) => () => checkEvmOwners({ ...base, ...prepared(calls), ...more })
  const charge = usdc(fees, '0.05')
  const have = [owner('a'), addressOwner(code)]
  it('accepts setting, replacing and removing the code when that is what was asked', () => {
    expect(own([...ownerSync(me, [owner('a')], [owner('a')], owner('a'), code), charge], { recovery: code })).not.toThrow()
    expect(own([...ownerSync(me, have, [owner('a')], owner('a'), addr('7')), charge], { recovery: addr('7') })).not.toThrow()
    expect(own([...ownerSync(me, have, [owner('a')], owner('a'), null), charge], { recovery: null })).not.toThrow()
  })
  it('refuses another address, removing the code unasked, a payment on top, another wallet or fee', () => {
    expect(own([...ownerSync(me, [owner('a')], [owner('a')], owner('a'), mallory), charge], { recovery: code })).toThrow(/not your recovery code/)
    expect(own([...ownerSync(me, [owner('a')], [owner('a')], owner('a'), mallory), charge])).toThrow(/not your recovery code/)
    expect(own([...ownerSync(me, have, [owner('a')], owner('a'), null), charge])).toThrow(/removes your recovery code/)
    expect(own([charge, usdc(mallory, '1')], { recovery: code })).toThrow(/more than change/)
    expect(own([charge], { sender: mallory })).toThrow(/different wallet/)
    expect(own([usdc(fees, '1')])).toThrow(/fee differs/)
    const inUsdt = transferCall({ usdt: EVM_USDT[8453] } as EvmNet, 'USDT', fees, 50_000n)
    expect(own([inUsdt], { feeAsset: 'USDT' })).not.toThrow()
    expect(own([inUsdt])).toThrow(/not a USDC payment/)
    expect(own([charge], { feeAsset: 'USDT' })).toThrow(/not a USDT payment/)
  })
  it('an ordinary send can neither add nor remove a code', () => {
    expect(check([...ownerSync(me, [owner('a')], [owner('a')], owner('a'), mallory), ...good])).toThrow(/not your recovery code/)
    expect(check([...ownerSync(me, have, [owner('a')], owner('a'), null), ...good])).toThrow(/removes your recovery code/)
  })
})

/* ----------------------------------------------------------------------- CCTP burn to Stellar (Monad) */
const MONAD = 143
const monad = CCTP_EVM[MONAD]!
const GOOD_STELLAR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const OTHER_STELLAR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey()
const asBurn = { chainId: MONAD, amount: '10', recipient: GOOD_STELLAR, fee: '0.05', owners: [owner('a'), owner('b')] }
const burnCalls = (amount = '10', recipient = GOOD_STELLAR): Call[] => cctpBurnCalls(MONAD, parseUnits(amount, 6), recipient).map((c) => ({ to: c.target, value: c.value, data: c.data }))
const fee = (x = '0.05'): Call => ({ to: monad.usdc, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function transfer(address to, uint256 amount) returns (bool)']), functionName: 'transfer', args: [fees, parseUnits(x, 6)] }) })
const burn = (calls: Call[], more: object = {}, paymaster?: Hex) => () => checkEvmBurn({ ...asBurn, ...prepared(calls, paymaster, MONAD), ...more })
const MESSENGER_ABI = parseAbi(['function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)'])
/** The messenger call with one argument changed. */
const tweak = (over: Partial<Record<'amount' | 'domain' | 'recipient' | 'token' | 'caller' | 'maxFee' | 'finality' | 'hook', unknown>>): Call => {
  const fwd = cctpContractBytes32(CCTP_STELLAR_FORWARDER)
  const a = { amount: parseUnits('10', 6), domain: CCTP_STELLAR_DOMAIN, recipient: fwd, token: monad.usdc, caller: fwd, maxFee: 0n, finality: 2000, hook: cctpForwarderHook(GOOD_STELLAR), ...over } as any
  return { to: monad.tokenMessenger, value: 0n, data: encodeFunctionData({ abi: MESSENGER_ABI, functionName: 'depositForBurnWithHook', args: [a.amount, a.domain, a.recipient, a.token, a.caller, a.maxFee, a.finality, a.hook] }) }
}

describe('checkEvmBurn (USDC from Monad to Stellar through Circle)', () => {
  it('uses the contract addresses Circle publishes', () => {
    expect(monad.tokenMessenger).toBe('0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d')
    expect(monad.usdc).toBe('0x754704Bc059F8C67012fEd69BC8A327a5aafb603')
    expect(CCTP_STELLAR_FORWARDER).toBe('CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T')
    expect(CCTP_STELLAR_DOMAIN).toBe(27)
  })
  it('accepts approve, burn and the fee, and the wallet’s own passkey being added', () => {
    expect(burn([...burnCalls(), fee()])).not.toThrow()
    expect(burn([...ownerSync(me, [owner('a')], [owner('a'), owner('b')], owner('a')), ...burnCalls(), fee()])).not.toThrow()
    // the hand-made call below is byte-identical to the builder's, so the tests that change one field mean something
    expect(tweak({}).data).toBe(burnCalls()[1]!.data)
  })
  it('refuses another Stellar recipient or amount', () => {
    expect(burn([...burnCalls('10', OTHER_STELLAR), fee()])).toThrow(/exactly what was asked/)
    expect(burn([...burnCalls('11'), fee()])).toThrow(/exactly what was asked/)
    expect(burn([...burnCalls(), fee()], { amount: '9' })).toThrow(/exactly what was asked/)
  })
  it('refuses every changed field of the burn', () => {
    const [approve] = burnCalls()
    const other = `0x${'7'.repeat(64)}` as Hex
    for (const over of [
      { domain: 6 }, // a different destination chain
      { recipient: other }, // minted to someone else
      { caller: other }, // anyone else may finish it
      { caller: `0x${'0'.repeat(64)}` }, // open to anyone
      { token: addr('8') }, // a different token
      { maxFee: 1n }, // a CCTP fee
      { finality: 1000 }, // fast finality (and a fee)
      { hook: cctpForwarderHook(OTHER_STELLAR) }, // credited to another Stellar account
      { amount: parseUnits('10', 6) + 1n },
    ])
      expect(burn([approve!, tweak(over), fee()]), JSON.stringify(over, (_, v) => (typeof v === 'bigint' ? String(v) : v))).toThrow(/exactly what was asked/)
  })
  it('refuses an unlimited approval, a different spender, or the burn on another contract', () => {
    const [, b] = burnCalls()
    const approve = (spender: Address, x: bigint): Call => ({ to: monad.usdc, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function approve(address spender, uint256 amount) returns (bool)']), functionName: 'approve', args: [spender, x] }) })
    expect(burn([approve(monad.tokenMessenger, 2n ** 256n - 1n), b!, fee()])).toThrow(/exactly what was asked/)
    expect(burn([approve(mallory, parseUnits('10', 6)), b!, fee()])).toThrow(/exactly what was asked/)
    expect(burn([burnCalls()[0]!, { ...b!, to: mallory }, fee()])).toThrow(/exactly what was asked/)
  })
  it('refuses extra, missing or reordered calls and any other fee', () => {
    const [a, b] = burnCalls()
    expect(burn([a!, b!])).toThrow(/exactly a USDC burn/)
    expect(burn([a!, b!, fee(), fee()])).toThrow(/exactly a USDC burn/)
    expect(burn([b!, a!, fee()])).toThrow(/exactly what was asked/)
    expect(burn([a!, b!, { to: mallory, value: 1n, data: '0x' }])).toThrow(/USDC payment/)
    expect(burn([a!, b!, fee('1')])).toThrow(/fee differs/)
    expect(burn([a!, b!, fee('30')], { fee: '30' })).toThrow(/too high/)
  })
  it('refuses a stranger’s passkey, losing your own, a swapped hash, self-paid gas, another network or a bad recipient', () => {
    expect(burn([...ownerSync(me, [owner('a')], [owner('a'), owner('c')], owner('a')), ...burnCalls(), fee()])).toThrow(/not yours/)
    expect(burn([...ownerSync(me, [owner('a'), owner('b')], [owner('a')], owner('a')), ...burnCalls(), fee()])).toThrow(/removes/)
    expect(burn([...burnCalls(), fee()], { challenge: `0x${'0'.repeat(64)}` })).toThrow(/does not match/)
    expect(burn([...burnCalls(), fee()], {}, '0x')).toThrow(/gas/)
    expect(burn([...burnCalls(), fee()], { chainId: 137 })).toThrow(/not available/)
    expect(burn([...burnCalls(), fee()], { recipient: '0x1234' })).toThrow(/Stellar address/)
  })
})

describe('checkEvmSwapBurn (MON or ETH to USDC on Stellar in one operation)', () => {
  const at = (c: { target: Address; value: bigint; data: Hex }): Call => ({ to: c.target, value: c.value, data: c.data })
  const swap = (o: { chain?: number; in?: string; out?: string; tier?: number; to?: Address } = {}) => at(swapToUsdcCall(o.chain ?? MONAD, parseUnits(o.in ?? '2000', 18), parseUnits(o.out ?? '10', 6), o.tier ?? 3000, o.to ?? me))
  const coin = (x = '16'): Call => ({ to: fees, value: parseUnits(x, 18), data: '0x' })
  const asked = { chainId: MONAD, swap: '2000', amount: '10', tier: 3000, recipient: GOOD_STELLAR, sender: me, fee: '16', native: 'MON', owners: [owner('a'), owner('b')] }
  const run = (calls: Call[], more: object = {}, chain = MONAD) => () => checkEvmSwapBurn({ ...asked, ...prepared(calls, undefined, chain), ...more })
  it('accepts the swap, the burn and the fee, on Monad and on Base', () => {
    expect(run([swap(), ...burnCalls(), coin()])).not.toThrow()
    const base = [swap({ chain: 8453, in: '0.01', tier: 100 }), ...cctpBurnCalls(8453, parseUnits('10', 6), GOOD_STELLAR).map(at), coin('0.0001')]
    expect(run(base, { chainId: 8453, swap: '0.01', tier: 100, fee: '0.0001', native: 'ETH' }, 8453)).not.toThrow()
  })
  it('refuses USDC paid to someone else, a lower minimum, another amount, pool, router or Stellar account', () => {
    expect(run([swap({ to: mallory }), ...burnCalls(), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap({ out: '1' }), ...burnCalls(), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap({ in: '3000' }), ...burnCalls(), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap({ tier: 500 }), ...burnCalls(), coin()])).toThrow(/exactly what was asked/)
    expect(run([{ ...swap(), to: mallory }, ...burnCalls(), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap(), ...burnCalls('10', OTHER_STELLAR), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap(), ...burnCalls('9'), coin()])).toThrow(/exactly what was asked/)
  })
  it('refuses extra or missing calls, another wallet, pool or network, and a fee that differs or is too high', () => {
    expect(run([swap(), ...burnCalls()])).toThrow(/not exactly a swap/)
    expect(run([swap(), ...burnCalls(), coin(), coin()])).toThrow(/not exactly a swap/)
    expect(run([...burnCalls(), swap(), coin()])).toThrow(/exactly what was asked/)
    expect(run([swap(), ...burnCalls(), coin('17')])).toThrow(/fee differs/)
    expect(run([swap(), ...burnCalls(), fee()])).toThrow(/fee differs/)
    expect(run([swap(), ...burnCalls(), coin('41')], { fee: '41' })).toThrow(/too high/) // the most is 20 MON + 1%
    expect(run([swap(), ...burnCalls(), coin()], { sender: mallory })).toThrow(/different wallet/)
    expect(run([swap(), ...burnCalls(), coin()], { tier: 10_000 })).toThrow(/not available/)
    expect(run([swap(), ...burnCalls(), coin()], { chainId: 137 })).toThrow(/not available/)
  })
  it('uses the addresses Uniswap publishes', () => {
    expect(EVM_DEX[143]!.router).toBe('0xfe31f71c1b106eac32f1a19239c9a9a72ddfb900')
    expect(EVM_DEX[8453]!.router).toBe('0x2626664c2603336E57B271c5C0b26F421741e481')
  })
})

/* ----------------------------------------------------------------------- USDC to MON through KyberSwap */
const KYBER_ABI = parseAbi([
  'struct D { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct X { address callTarget; address approveTarget; bytes targetData; D desc; bytes clientData; }',
  'function swap(X execution) payable returns (uint256, uint256)',
])
const NET = parseUnits('999.95', 6)
const kyberData = (over: object = {}): Hex =>
  encodeFunctionData({ abi: KYBER_ABI, functionName: 'swap', args: [{ callTarget: addr('7'), approveTarget: addr('0'), targetData: '0x1234', clientData: '0x', desc: { srcToken: monad.usdc, dstToken: KYBER_NATIVE, srcReceivers: [addr('7')], srcAmounts: [NET], feeReceivers: [], feeAmounts: [], dstReceiver: me, amount: NET, minReturnAmount: parseUnits('110000', 18), flags: 512n, permit: '0x', ...over } }] })
const kyberCalls = (over: object = {}, amount = NET): Call[] => [...kyberSwapCalls(MONAD, amount, kyberData(over)).map((c) => ({ to: c.target, value: c.value, data: c.data })), fee()]
const kyber = (calls: Call[], more: object = {}) => () => checkEvmKyberSwap({ chainId: MONAD, amount: '1000', minOut: '110000', fee: '0.05', owners: [owner('a'), owner('b')], sender: me, ...prepared(calls, undefined, MONAD), ...more })

describe('checkEvmKyberSwap (USDC to MON on Monad)', () => {
  it('accepts exactly the swap asked, the fee taken from inside it', () => {
    expect(kyber(kyberCalls())).not.toThrow()
    expect(kyber(kyberCalls({ minReturnAmount: parseUnits('111000', 18) }))).not.toThrow()
  })
  it('holds on every network, each with its own USDC only', () => {
    for (const [id, token] of Object.entries(KYBER_USDC)) {
      const go = (srcToken: Hex) => () => checkKyberSwap({ chainId: Number(id), data: kyberData({ srcToken }), amount: NET, minOut: parseUnits('110000', 18), wallet: me })
      expect(go(token)).not.toThrow()
      expect(go(addr('8'))).toThrow(/different coins/)
      expect(kyberSwapCalls(Number(id), NET, '0x')[0]!.target).toBe(token)
    }
    expect(() => kyberSwapCalls(56, NET, '0x')).toThrow(/not available/)
  })
  it('refuses every term that could cost the person money', () => {
    for (const [over, why] of [
      [{ dstReceiver: mallory }, /someone else/],
      [{ minReturnAmount: parseUnits('109999', 18) }, /less than the review/],
      [{ dstToken: addr('8') }, /different coins/],
      [{ srcToken: addr('8') }, /different coins/],
      [{ amount: NET + 1n }, /different amount/],
      [{ flags: 513n }, /terms/], // a partial fill: the minimum no longer holds
      [{ flags: 514n }, /terms/],
      [{ permit: '0x12' }, /terms/],
      [{ feeReceivers: [mallory], feeAmounts: [1n] }, /terms/],
    ] as const)
      expect(kyber(kyberCalls(over)), String(why)).toThrow(why)
  })
  it('refuses another router, a larger approval, an extra call, a different fee or wallet', () => {
    const [a, b, c] = kyberCalls() as [Call, Call, Call]
    expect(kyber([a, { ...b, to: mallory }, c])).toThrow(/exactly what was asked/)
    expect(kyber([kyberCalls({}, NET * 2n)[0]!, b, c])).toThrow(/exactly what was asked/)
    expect(kyber([{ ...a, data: a.data.replace(KYBER_ROUTER.slice(2).toLowerCase(), mallory.slice(2)) as Hex }, b, c])).toThrow(/exactly what was asked/)
    expect(kyber([a, b, c, usdc(mallory, '1')])).toThrow(/exactly a swap/)
    expect(kyber([a, b, fee('0.06')])).toThrow(/fee differs/)
    expect(kyber([a, { ...b, data: '0x12345678' }, c])).toThrow(/cannot be read/)
    expect(kyber([a, b, c], { sender: mallory })).toThrow(/different wallet/)
  })
})
