/**
 * The public pages' own words, for readers that don't run scripts. scripts/prerender.mjs runs this after the build and
 * writes each page as plain HTML and as Markdown, so the text always comes from the page itself. The docs have their own
 * source (lib/docs.ts). Pages behind sign-in are not here: they have nothing to read without an account.
 */
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom'
import Landing from './pages/Landing'
import Developers from './pages/Developers'
import Changelog from './pages/Changelog'
import Transparency from './pages/Transparency'
import Terms from './pages/Terms'
import Privacy from './pages/Privacy'
import PayLinkInfo from './pages/PayLinkInfo'
import SecurityInfo from './pages/SecurityInfo'
import Proof from './pages/Proof'
import CoinGecko from './pages/CoinGecko'
import Move from './pages/Move'
import Brand from './pages/Brand'
import DevApply from './pages/dev/Apply'
import { SolanaPublic } from './pages/app/Solana'

export const PAGES: Record<string, ReactElement> = {
  '/': <Landing />,
  '/developers': <Developers />,
  '/changelog': <Changelog />,
  '/transparency': <Transparency />,
  '/terms': <Terms />,
  '/privacy': <Privacy />,
  '/pay-link': <PayLinkInfo />,
  '/security': <SecurityInfo />,
  '/proof': <Proof />,
  '/coingecko': <CoinGecko />,
  '/solana': <SolanaPublic />,
  '/move': <Move />,
  '/brand': <Brand />,
  '/developers/apply': <DevApply />,
}

export const renderPage = (path: string) => renderToStaticMarkup(<StaticRouter location={path}>{PAGES[path]}</StaticRouter>)
