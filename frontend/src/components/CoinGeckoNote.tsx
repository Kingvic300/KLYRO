/** "Data by CoinGecko": says where a number on this screen comes from. CoinGecko asks for this credit. */
export function CoinGeckoNote({ what, className = '' }: { what: string; className?: string }) {
  return (
    <p className={`text-xs text-dim ${className}`}>
      {what}{' '}
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="font-medium text-acid-ink underline underline-offset-2">
        Data by CoinGecko
      </a>
    </p>
  )
}
