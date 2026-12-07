/**
 * Shown only on the old address (klyro-w48l.vercel.app), which keeps running while people move their
 * wallets: points them to the new address and the move guide.
 */
export function MovedBanner() {
  if (location.hostname !== 'klyro-w48l.vercel.app') return null
  return (
    <div role="status" className="sticky top-0 z-[60] bg-[#ffb547] px-4 py-2.5 text-center text-sm font-medium text-black">
      Klyro has moved to klyro.usestakesync.xyz.{' '}
      <a href="https://klyro.usestakesync.xyz/move" className="underline underline-offset-4">
        How to move your wallet
      </a>
    </div>
  )
}
