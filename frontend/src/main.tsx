import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import './index.css'
import Landing from './pages/Landing'
import Developers from './pages/Developers'
import AppShell from './pages/app/AppShell'
import Swap from './pages/app/Swap'
import Assistant from './pages/app/Assistant'
import Contacts from './pages/app/Contacts'
import Settings from './pages/app/Settings'
import Recover from './pages/app/Recover'
import Security from './pages/app/Security'
import Verify from './pages/app/Verify'
import Pay from './pages/app/Pay'
import Requests from './pages/app/Requests'
import RecurringPage from './pages/app/Recurring'
import Portfolio from './pages/app/Portfolio'
import Chains from './pages/app/Chains'
import Connect from './pages/app/Connect'
import StellarBills from './pages/app/Bills'
import CashOut from './pages/app/CashOut'
import Receipt from './pages/Receipt'
import PayLink from './pages/PayLink'
import ConnectPopup from './pages/ConnectPopup'
import DevDashboard from './pages/app/DevDashboard'
import { Toaster } from './components/Toast'
import { ComingSoon } from './components/ComingSoon'
import { RouteError } from './components/RouteError'

const router = createBrowserRouter([
  { path: '/', element: <Landing />, errorElement: <RouteError /> },
  { path: '/developers', element: <Developers />, errorElement: <RouteError /> },
  { path: '/recover', element: <Recover />, errorElement: <RouteError /> },
  { path: '/pay/:id', element: <PayLink />, errorElement: <RouteError /> },
  { path: '/receipt/:hash', element: <Receipt />, errorElement: <RouteError /> },
  { path: '/connect', element: <ConnectPopup />, errorElement: <RouteError /> },
  {
    path: '/app',
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Portfolio /> },
      { path: 'send', element: <ComingSoon title="Send" /> },
      { path: 'receive', element: <ComingSoon title="Receive" /> },
      { path: 'tokens', element: <ComingSoon title="Tokens" /> },
      { path: 'swap', element: <Swap /> },
      { path: 'activity', element: <ComingSoon title="Activity" /> },
      { path: 'buy', element: <ComingSoon title="Buy" note="Buying USDC or XLM with naira is coming soon. You can already cash out to a Nigerian bank." /> },
      { path: 'cash-out', element: <CashOut /> },
      { path: 'bills', element: <ComingSoon title="Bills" note="More bill payments are coming soon. Airtime, data, electricity and TV work today under Pay." /> },
      { path: 'assistant', element: <Assistant /> },
      { path: 'earn', element: <ComingSoon title="Earn" /> },
      { path: 'dapps', element: <ComingSoon title="dApps" /> },
      { path: 'names', element: <ComingSoon title="Names" /> },
      { path: 'contacts', element: <Contacts /> },
      { path: 'recovery', element: <ComingSoon title="Wallet recovery" /> },
      { path: 'sessions', element: <ComingSoon title="Wallet sessions" /> },
      { path: 'controls', element: <ComingSoon title="Wallet limits" /> },
      { path: 'settings', element: <Settings /> },
      { path: 'security', element: <Security /> },
      { path: 'verify', element: <Verify /> },
      { path: 'pay', element: <Pay /> },
      { path: 'requests', element: <Requests /> },
      { path: 'recurring', element: <RecurringPage /> },
      { path: 'portfolio', element: <Portfolio /> },
      { path: 'networks', element: <Chains /> },
      { path: 'connect', element: <Connect /> },
      { path: 'stellar-bills', element: <StellarBills /> },
      { path: 'dev', element: <DevDashboard /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
    <Toaster />
  </StrictMode>,
)
