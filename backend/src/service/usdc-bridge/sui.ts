/**
 * The Sui side of a USDC transfer: Circle's CCTP V2 burn, and the mint that finishes a transfer into Sui (Circle does not deliver
 * there, so someone submits it; the USDC goes to the recipient in the message whoever that is). Ids are Circle's mainnet packages.
 *
 * Adapted from Xebra (https://github.com/xebra-org/xebra, commit 1c480fd, packages/sdk/src/build/sui.ts and sui-mint.ts),
 * Apache-2.0: see sdk/LICENSE-APACHE-xebra. Changed by Klyro: one file, no Xebra fee, and shared address checks.
 */
import { SuiGrpcClient } from '@mysten/sui/grpc'
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { hexToBytes, type Hex } from 'viem'

const ID = {
  mt: '0x16bcfcfc465f96281663a344641c017de84529370e11aa3879d0dce43ad6db87',
  tmm: '0xeb14978abfe93a37c5d5bf86a0623b923553a5f0e794daac7724f1e2fdbfb830',
  tmmState: '0x06fb166941cd7bc095edc019d054a753ec3f1e4c25f28f2ecc4a6cfa0a9b1167',
  mtState: '0x0c067f7d325e5b60e3179712e7783534ba1556cbb3d359d8161497e37689230c',
  handler: '0x185ed207c4d64fc594882ab927f9f3c6ff957aad03df8a731ba64378faeeb2bf',
  handlerState: '0xa32de8a6dd0178fb05f662929d55cddb69a25c26bde4b83f89e36d17ead94c41',
  treasury: '0x57d6725e7a8b49a7b2a612f6bd66ab5f39fc95332ca48be421c3229d514a6de7',
  denyList: '0x403',
  clock: '0x6',
}
export const SUI_USDC_TYPE = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
export const SUI_ADDRESS = /^0x[0-9a-fA-F]{64}$/

let client: SuiGrpcClient | null = null
export const suiClient = () => (client ??= new SuiGrpcClient({ network: 'mainnet', baseUrl: 'https://fullnode.mainnet.sui.io:443' }))

/** The burn's calls, unresolved: no node is asked anything. */
export function suiBurn(p: { sender: string; amount: bigint; domain: number; mintRecipient: Hex; destinationCaller: Hex; maxFee: bigint; finality: number; hookData: Hex }): Transaction {
  const tx = new Transaction()
  tx.setSender(p.sender)
  // Coins and the address balance both count: a wallet can hold all its USDC in either.
  const coin = tx.add(coinWithBalance({ type: SUI_USDC_TYPE, balance: p.amount, useGasCoin: false }))
  const burn = tx.moveCall({
    target: `${ID.tmm}::deposit_for_burn::deposit_for_burn`,
    arguments: [coin, tx.pure.u32(p.domain), tx.pure.address(p.mintRecipient), tx.pure.address(p.destinationCaller), tx.pure.u256(p.maxFee), tx.pure.u32(p.finality), tx.pure.vector('u8', Array.from(hexToBytes(p.hookData))), tx.object(ID.tmmState)],
    typeArguments: [SUI_USDC_TYPE],
  })
  const ticket = tx.moveCall({ target: `${ID.handler}::handler::burn`, arguments: [tx.object(ID.handlerState), burn[0], burn[1], tx.object(ID.denyList), tx.object(ID.treasury)] })
  tx.moveCall({ target: `${ID.tmm}::deposit_for_burn::complete_burn`, arguments: [ticket[0], tx.object(ID.tmmState), tx.object(ID.mtState)], typeArguments: [SUI_USDC_TYPE, `${ID.handler}::handler::Auth`] })
  return tx
}

/** The mint's calls, in the order Circle's own mints run. */
export function suiMint(p: { sender: string; message: Hex; attestation: Hex }): Transaction {
  const tx = new Transaction()
  tx.setSender(p.sender)
  const raw = (h: Hex) => tx.pure.vector('u8', Array.from(hexToBytes(h)))
  const receipt = tx.moveCall({ target: `${ID.mt}::receive_message::receive_message`, arguments: [raw(p.message), raw(p.attestation), tx.object(ID.mtState)] })
  const minted = tx.moveCall({ target: `${ID.tmm}::handle_receive_message::prepare_mint`, arguments: [receipt[0], tx.object(ID.tmmState), tx.object(ID.clock)], typeArguments: [SUI_USDC_TYPE] })
  const ticket = tx.moveCall({ target: `${ID.handler}::handler::mint`, arguments: [tx.object(ID.handlerState), minted[0], tx.object(ID.tmmState), tx.object(ID.treasury), tx.object(ID.denyList)] })
  tx.moveCall({ target: `${ID.tmm}::handle_receive_message::complete_mint`, arguments: [ticket[0], tx.object(ID.tmmState), tx.object(ID.mtState)], typeArguments: [SUI_USDC_TYPE, `${ID.handler}::handler::Auth`] })
  return tx
}
