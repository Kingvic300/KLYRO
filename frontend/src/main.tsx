import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import './index.css'
import Landing from './pages/Landing'
import Developers from './pages/Developers'
import AppShell from './pages/app/AppShell'
import Overview from './pages/app/Overview'
import Send from './pages/app/Send'
import Receive from './pages/app/Receive'
import Tokens from './pages/app/Tokens'
import Swap from './pages/app/Swap'
import Activity from './pages/app/Activity'
import Assistant from './pages/app/Assistant'
import Earn from './pages/app/Earn'
import Dapps from './pages/app/Dapps'
import Names from './pages/app/Names'
import Contacts from './pages/app/Contacts'
import Recovery from './pages/app/Recovery'
import Sessions from './pages/app/Sessions'
import Controls from './pages/app/Controls'
import Settings from './pages/app/Settings'
import Recover from './pages/app/Recover'
import { Bills, Buy, CashOut } from './pages/app/Naira'
import Security from './pages/app/Security'
import Verify from './pages/app/Verify'
import Pay from './pages/app/Pay'
import Requests from './pages/app/Requests'
import RecurringPage from './pages/app/Recurring'
import Portfolio from './pages/app/Portfolio'
import Chains from './pages/app/Chains'
import Connect from './pages/app/Connect'
import StellarBills from './pages/app/Bills'
import Receipt from './pages/Receipt'
import PayLink from './pages/PayLink'
import ConnectPopup from './pages/ConnectPopup'
import DevDashboard from './pages/app/DevDashboard'
import { Toaster } from './components/Toast'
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
      { index: true, element: <Overview /> },
      { path: 'send', element: <Send /> },
      { path: 'receive', element: <Receive /> },
      { path: 'tokens', element: <Tokens /> },
      { path: 'swap', element: <Swap /> },
      { path: 'activity', element: <Activity /> },
      { path: 'buy', element: <Buy /> },
      { path: 'cash-out', element: <CashOut /> },
      { path: 'bills', element: <Bills /> },
      { path: 'assistant', element: <Assistant /> },
      { path: 'earn', element: <Earn /> },
      { path: 'dapps', element: <Dapps /> },
      { path: 'names', element: <Names /> },
      { path: 'contacts', element: <Contacts /> },
      { path: 'recovery', element: <Recovery /> },
      { path: 'sessions', element: <Sessions /> },
      { path: 'controls', element: <Controls /> },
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
