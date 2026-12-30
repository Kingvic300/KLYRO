/** The web app's entry point: every route, and what starts when a page loads. */
import { captureInvite } from './lib/stellar'
import Home from './pages/app/Home'
import HistoryPage from './pages/app/StellarActivity'
import { StrictMode } from 'react'
import { MotionConfig } from 'motion/react'
import { listenForInstall } from './lib/install'
import { createRoot } from 'react-dom/client'
import { startPageMotion } from './lib/pageMotion'
import { wakeSuccessSound } from './lib/successSound'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import './index.css'
import Landing from './pages/Landing'
import Developers from './pages/Developers'
import Docs, { OldDocs } from './pages/Docs'
import Changelog from './pages/Changelog'
import Status from './pages/Status'
import Transparency from './pages/Transparency'
import Terms from './pages/Terms'
import Privacy from './pages/Privacy'
import PayLinkInfo from './pages/PayLinkInfo'
import SecurityInfo from './pages/SecurityInfo'
import Proof from './pages/Proof'
import Market, { AssetPage } from './pages/app/Market'
import Move from './pages/Move'
import Brand from './pages/Brand'
import AppShell from './pages/app/AppShell'
import Swap from './pages/app/Swap'
import Contacts from './pages/app/Contacts'
import Settings from './pages/app/Settings'
import Support from './pages/app/Support'
import KlyroIdPage from './pages/app/KlyroId'
import DeleteAccount from './pages/app/DeleteAccount'
import Recover from './pages/app/Recover'
import RecoverWallet from './pages/RecoverWallet'
import RecoverWithCode from './pages/RecoverWithCode'
import GuardianApprove from './pages/app/GuardianApprove'
import Security from './pages/app/Security'
import Pay, { Send } from './pages/app/Pay'
import AddMoney from './pages/app/AddMoney'
import Requests from './pages/app/Requests'
import RecurringPage from './pages/app/Recurring'
import PaydayPage from './pages/app/Payday'
import Portfolio from './pages/app/Portfolio'
import Mix from './pages/app/Mix'
import SolanaPage, { SolanaPublic } from './pages/app/Solana'
import Chains from './pages/app/Chains'
import GnoPage from './pages/app/GnoPage'
import CrossChain from './pages/app/CrossChain'
import Connect from './pages/app/Connect'
import StellarBills from './pages/app/Bills'
import NairaAccount from './pages/app/NairaAccount'
import Receipt from './pages/Receipt'
import PayLink from './pages/PayLink'
import Claim from './pages/Claim'
import SplitPage from './pages/app/Split'
import ConnectPopup from './pages/ConnectPopup'
import Person from './pages/app/Person'
import Invite from './pages/app/Invite'
import Rates from './pages/app/Rates'
import Statement from './pages/app/Statement'
import Wrapped from './pages/app/Wrapped'
import Spending from './pages/app/Spending'
import DevApply from './pages/dev/Apply'
import Console from './pages/dev/Console'
import { Toaster } from './components/Toast'
import { NotFound, RouteError } from './components/RouteError'
import { listenForErrors, stopReports } from './lib/report'
import { startEyes } from './lib/eyes'
import { MovedBanner } from './components/MovedBanner'

// A deploy replaces the hashed files under an open tab, so a button that loads one on demand did nothing.
// Reload once to get the new build; the time stamp stops a loop when the file really is missing.
// Vite also sends this event when the code after an import fails, so only a file that did not load counts
// (Chrome, Firefox and Safari each word it differently; the last is Vite's own, for styles).
const NOT_LOADED = /dynamically imported module|importing a module script failed|unable to preload css/i
window.addEventListener('vite:preloadError', (e) => {
  if (!NOT_LOADED.test(String((e as Event & { payload?: unknown }).payload))) return
  if (Date.now() - Number(sessionStorage.getItem('klyro.reloaded') ?? 0) < 60_000) return
  e.preventDefault()
  stopReports()
  sessionStorage.setItem('klyro.reloaded', String(Date.now()))
  location.reload()
})

const router = createBrowserRouter([
  { path: '/', element: <Landing />, errorElement: <RouteError /> },
  { path: '/developers', element: <Developers />, errorElement: <RouteError /> },
  { path: '/changelog', element: <Changelog />, errorElement: <RouteError /> },
  { path: '/status', element: <Status />, errorElement: <RouteError /> },
  { path: '/transparency', element: <Transparency />, errorElement: <RouteError /> },
  { path: '/pay-link', element: <PayLinkInfo />, errorElement: <RouteError /> },
  { path: '/security', element: <SecurityInfo />, errorElement: <RouteError /> },
  { path: '/proof', element: <Proof />, errorElement: <RouteError /> },
  { path: '/terms', element: <Terms />, errorElement: <RouteError /> },
  { path: '/privacy', element: <Privacy />, errorElement: <RouteError /> },
  { path: '/coingecko', element: <Navigate to="/" replace /> },
  { path: '/solana', element: <SolanaPublic />, errorElement: <RouteError /> },
  { path: '/move', element: <Move />, errorElement: <RouteError /> },
  { path: '/brand', element: <Brand />, errorElement: <RouteError /> },
  { path: '/docs', element: <Docs />, errorElement: <RouteError /> },
  { path: '/docs/:page', element: <Docs />, errorElement: <RouteError /> },
  { path: '/developers/:page', element: <OldDocs />, errorElement: <RouteError /> },
  { path: '/developers/apply', element: <DevApply />, errorElement: <RouteError /> },
  { path: '/console/*', element: <Console />, errorElement: <RouteError /> },
  { path: '/recover', element: <Recover />, errorElement: <RouteError /> },
  { path: '/recover-code', element: <RecoverWithCode />, errorElement: <RouteError /> },
  { path: '/recover-wallet', element: <RecoverWallet />, errorElement: <RouteError /> },
  { path: '/pay/:id', element: <PayLink />, errorElement: <RouteError /> },
  { path: '/claim', element: <Claim />, errorElement: <RouteError /> },
  { path: '*', element: <NotFound /> },
  { path: '/receipt/:hash', element: <Receipt />, errorElement: <RouteError /> },
  { path: '/connect', element: <ConnectPopup />, errorElement: <RouteError /> },
  {
    path: '/app',
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      { path: 'history', element: <HistoryPage /> },
      { path: 'send', element: <Send /> },
      { path: 'receive', element: <AddMoney /> },
      { path: 'add', element: <Navigate to="/app/receive" replace /> },
      { path: 'tokens', element: <Navigate to="/app/portfolio" replace /> },
      { path: 'swap', element: <Swap /> },
      { path: 'activity', element: <Navigate to="/app/history" replace /> },
      { path: 'buy', element: <NairaAccount dir="in" /> },
      { path: 'cash-out', element: <NairaAccount dir="out" /> },
      { path: 'bills', element: <StellarBills /> },
      { path: 'earn', element: <Navigate to="/app" replace /> },
      { path: 'dapps', element: <Navigate to="/app" replace /> },
      { path: 'names', element: <Navigate to="/app/id" replace /> },
      { path: 'id', element: <KlyroIdPage /> },
      { path: 'contacts', element: <Contacts /> },
      { path: 'people/:who', element: <Person /> },
      { path: 'invite', element: <Invite /> },
      { path: 'rates', element: <Rates /> },
      { path: 'market', element: <Market /> },
      { path: 'asset/:assetId', element: <AssetPage /> },
      { path: 'coingecko', element: <Navigate to="/app/market" replace /> },
      { path: 'statement', element: <Statement /> },
      { path: 'wrapped', element: <Wrapped /> },
      { path: 'spending', element: <Spending /> },
      { path: 'recovery', element: <Navigate to="/app/security/recovery" replace /> },
      { path: 'sessions', element: <Navigate to="/app/security/devices" replace /> },
      { path: 'controls', element: <Navigate to="/app/security" replace /> },
      { path: 'settings', element: <Settings /> },
      { path: 'support', element: <Support /> },
      { path: 'delete-account', element: <DeleteAccount /> },
      { path: 'security', element: <Security /> },
      { path: 'guardian', element: <GuardianApprove /> },
      { path: 'security/:tab', element: <Security /> },
      { path: 'pay', element: <Pay /> },
      { path: 'requests', element: <Requests /> },
      { path: 'split', element: <SplitPage /> },
      { path: 'payday', element: <PaydayPage /> },
      { path: 'card', element: <Navigate to="/app" replace /> },
      { path: 'recurring', element: <RecurringPage /> },
      { path: 'portfolio', element: <Portfolio /> },
      { path: 'mix', element: <Mix /> },
      { path: 'bitcoin', element: <Navigate to="/app/receive?net=btc" replace /> },
      { path: 'gno', element: <GnoPage /> },
      { path: 'solana', element: <SolanaPage /> },
      { path: 'networks', element: <Chains /> },
      { path: 'cross-chain', element: <CrossChain /> },
      { path: 'connect', element: <Connect /> },
      { path: 'stellar-bills', element: <Navigate to="/app/bills" replace /> },
      { path: 'dev', element: <Navigate to="/console" replace /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
])

listenForErrors()
startEyes()
listenForInstall()
captureInvite()
startPageMotion()
wakeSuccessSound()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Motion's own (JS) animations follow the OS reduced-motion setting too, not just CSS ones. */}
    <MotionConfig reducedMotion="user">
      <MovedBanner />
      {/* No transitions: a page change is drawn at once. As a low-priority transition it could be put off
          for as long as the page stayed busy, so on slower laptops the address changed and the page didn't. */}
      <RouterProvider router={router} useTransitions={false} />
      <Toaster />
    </MotionConfig>
  </StrictMode>,
)
