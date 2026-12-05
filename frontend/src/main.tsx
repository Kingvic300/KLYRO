import { captureInvite } from './lib/stellar'
import Home from './pages/app/Home'
import HistoryPage from './pages/app/StellarActivity'
import { StrictMode } from 'react'
import { MotionConfig } from 'motion/react'
import { listenForInstall } from './lib/install'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import './index.css'
import Landing from './pages/Landing'
import Developers from './pages/Developers'
import Changelog from './pages/Changelog'
import Brand from './pages/Brand'
import AppShell from './pages/app/AppShell'
import Swap from './pages/app/Swap'
import Assistant from './pages/app/Assistant'
import Contacts from './pages/app/Contacts'
import Settings from './pages/app/Settings'
import DeleteAccount from './pages/app/DeleteAccount'
import Recover from './pages/app/Recover'
import Security from './pages/app/Security'
import Verify from './pages/app/Verify'
import Pay, { Send } from './pages/app/Pay'
import ReceiveStellar from './pages/app/ReceiveStellar'
import { DApps, Earn } from './pages/app/Directory'
import Requests from './pages/app/Requests'
import RecurringPage from './pages/app/Recurring'
import Portfolio from './pages/app/Portfolio'
import Chains from './pages/app/Chains'
import Connect from './pages/app/Connect'
import StellarBills from './pages/app/Bills'
import CashOut from './pages/app/CashOut'
import BuyNaira from './pages/app/BuyNaira'
import Receipt from './pages/Receipt'
import PayLink from './pages/PayLink'
import Claim from './pages/Claim'
import SplitPage from './pages/app/Split'
import ConnectPopup from './pages/ConnectPopup'
import Person from './pages/app/Person'
import Invite from './pages/app/Invite'
import Rates from './pages/app/Rates'
import Statement from './pages/app/Statement'
import DevApply from './pages/dev/Apply'
import Console from './pages/dev/Console'
import AdminShell from './pages/admin/AdminShell'
import AdminDevelopers from './pages/admin/Developers'
import { Apps as AdminApps, Deposits as AdminDeposits, Identity as AdminIdentity, Merchants as AdminMerchants, Naira as AdminNaira, Overview as AdminOverview } from './pages/admin/Sections'
import { Toaster } from './components/Toast'
import { RouteError } from './components/RouteError'

const router = createBrowserRouter([
  { path: '/', element: <Landing />, errorElement: <RouteError /> },
  { path: '/developers', element: <Developers />, errorElement: <RouteError /> },
  { path: '/changelog', element: <Changelog />, errorElement: <RouteError /> },
  { path: '/brand', element: <Brand />, errorElement: <RouteError /> },
  { path: '/developers/apply', element: <DevApply />, errorElement: <RouteError /> },
  { path: '/console', element: <Console />, errorElement: <RouteError /> },
  {
    path: '/admin',
    element: <AdminShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <AdminOverview /> },
      { path: 'developers', element: <AdminDevelopers /> },
      { path: 'merchants', element: <AdminMerchants /> },
      { path: 'identity', element: <AdminIdentity /> },
      { path: 'deposits', element: <AdminDeposits /> },
      { path: 'naira', element: <AdminNaira /> },
      { path: 'apps', element: <AdminApps /> },
    ],
  },
  { path: '/recover', element: <Recover />, errorElement: <RouteError /> },
  { path: '/pay/:id', element: <PayLink />, errorElement: <RouteError /> },
  { path: '/claim', element: <Claim />, errorElement: <RouteError /> },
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
      { path: 'receive', element: <ReceiveStellar /> },
      { path: 'tokens', element: <Navigate to="/app/portfolio" replace /> },
      { path: 'swap', element: <Swap /> },
      { path: 'activity', element: <Navigate to="/app/history" replace /> },
      { path: 'buy', element: <BuyNaira /> },
      { path: 'cash-out', element: <CashOut /> },
      { path: 'bills', element: <StellarBills /> },
      { path: 'assistant', element: <Assistant /> },
      { path: 'earn', element: <Earn /> },
      { path: 'dapps', element: <DApps /> },
      { path: 'names', element: <Navigate to="/app/settings" replace /> },
      { path: 'contacts', element: <Contacts /> },
      { path: 'people/:who', element: <Person /> },
      { path: 'invite', element: <Invite /> },
      { path: 'rates', element: <Rates /> },
      { path: 'statement', element: <Statement /> },
      { path: 'recovery', element: <Navigate to="/app/security" replace /> },
      { path: 'sessions', element: <Navigate to="/app/security" replace /> },
      { path: 'controls', element: <Navigate to="/app/security" replace /> },
      { path: 'settings', element: <Settings /> },
      { path: 'delete-account', element: <DeleteAccount /> },
      { path: 'security', element: <Security /> },
      { path: 'verify', element: <Verify /> },
      { path: 'pay', element: <Pay /> },
      { path: 'requests', element: <Requests /> },
      { path: 'split', element: <SplitPage /> },
      { path: 'recurring', element: <RecurringPage /> },
      { path: 'portfolio', element: <Portfolio /> },
      { path: 'networks', element: <Chains /> },
      { path: 'connect', element: <Connect /> },
      { path: 'stellar-bills', element: <Navigate to="/app/bills" replace /> },
      { path: 'dev', element: <Navigate to="/console" replace /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
])

listenForInstall()
captureInvite()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Motion's own (JS) animations follow the OS reduced-motion setting too, not just CSS ones. */}
    <MotionConfig reducedMotion="user">
      <RouterProvider router={router} />
      <Toaster />
    </MotionConfig>
  </StrictMode>,
)
