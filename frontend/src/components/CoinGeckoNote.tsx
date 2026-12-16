import { Link } from 'react-router-dom'

/** "Data by CoinGecko": says where a number on this screen comes from, and links to what Klyro does with it. */
export function CoinGeckoNote({ what, className = '' }: { what: string; className?: string }) {
  return (
    <p className={`text-xs text-dim ${className}`}>
      {what}{' '}
      <Link to="/coingecko" className="font-medium text-acid-ink underline underline-offset-2">
        Data by CoinGecko
      </Link>
    </p>
  )
}
