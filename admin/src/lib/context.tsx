import type { Role } from './roles'
import { createContext, useContext, type ReactNode } from 'react'
import type { ResourceInfo } from './api'

/** The resources the server offers and the network, loaded once after sign-in. */
export const AdminContext = createContext<{ resources: ResourceInfo[]; network: string | null; email: string; role: Role }>({ resources: [], network: null, email: '', role: 'analyst' })
export const useAdmin = () => useContext(AdminContext)
export const useResource = (key: string) => useAdmin().resources.find((r) => r.key === key) ?? null
export function AdminProvider({ value, children }: { value: { resources: ResourceInfo[]; network: string | null; email: string; role: Role }; children: ReactNode }) {
  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>
}
