/**
 * What this phone keeps. Secrets (the sign-in token, the account) are in the Keychain or Keystore; the rest is in the app's own
 * storage. Everything is read once at the start, so screens can read it without waiting.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'

const SECRET = ['klyro.session', 'klyro.device'] as const
type SecretKey = (typeof SECRET)[number]
const FIRST_RUN = 'klyro.installed'
const mem = new Map<string, string>()

const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

export async function loadStorage() {
  // iOS keeps the Keychain when an app is deleted: a fresh install must not open the last person's account.
  if (!(await AsyncStorage.getItem(FIRST_RUN))) {
    await Promise.all(SECRET.map((k) => SecureStore.deleteItemAsync(k, options)))
    await AsyncStorage.setItem(FIRST_RUN, '1')
  }
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('klyro.'))
  const [plain, secret] = await Promise.all([AsyncStorage.multiGet(keys), Promise.all(SECRET.map(async (k) => [k, await SecureStore.getItemAsync(k, options)] as const))])
  for (const [k, v] of [...plain, ...secret]) if (v !== null) mem.set(k, v)
}

export function read<T>(key: string): T | null {
  try {
    const v = mem.get(key)
    return v === undefined ? null : (JSON.parse(v) as T)
  } catch {
    return null
  }
}
export function write(key: string, value: unknown) {
  const v = JSON.stringify(value)
  mem.set(key, v)
  void AsyncStorage.setItem(key, v).catch(() => {})
}
/** Kept in the Keychain or Keystore. Waits, so nobody is told they are signed in before it is saved. */
export async function writeSecret(key: SecretKey, value: unknown) {
  const v = JSON.stringify(value)
  await SecureStore.setItemAsync(key, v, options)
  mem.set(key, v)
}
/** Signing out: everything about the person goes, except this phone's id (so the next sign-in isn't flagged as a new phone). */
export async function wipe() {
  const plain = [...mem.keys()].filter((k) => !(SECRET as readonly string[]).includes(k) && k !== FIRST_RUN)
  for (const k of [...plain, 'klyro.session']) mem.delete(k)
  await Promise.all([AsyncStorage.multiRemove(plain), SecureStore.deleteItemAsync('klyro.session', options)])
}
