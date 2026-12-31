/** The browser preview's stand-in for the Keychain. Never in a phone build (metro.config.js). */
export type SecureStoreOptions = { keychainAccessible?: number }
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 0
export const getItemAsync = async (k: string, _o?: SecureStoreOptions) => localStorage.getItem(`secure.${k}`)
export const setItemAsync = async (k: string, v: string, _o?: SecureStoreOptions) => localStorage.setItem(`secure.${k}`, v)
export const deleteItemAsync = async (k: string, _o?: SecureStoreOptions) => localStorage.removeItem(`secure.${k}`)
