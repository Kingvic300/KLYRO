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
import { Toaster } from './components/Toast'
import { RouteError } from './components/RouteError'

const router = createBrowserRouter([
  { path: '/', element: <Landing />, errorElement: <RouteError /> },
  { path: '/developers', element: <Developers />, errorElement: <RouteError /> },
  { path: '/recover', element: <Recover />, errorElement: <RouteError /> },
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
