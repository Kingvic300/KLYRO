/** Metro: lets the app use the SDK's payment check and a few pure helpers of the web app from source, so there is one copy of each. */
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const root = path.resolve(__dirname, '..')
const config = getDefaultConfig(__dirname)
const SHARED = [path.join(root, 'sdk/src'), path.join(root, 'frontend/src/lib')]
const EXACT = {
  '@klyro/sdk/login': path.join(root, 'sdk/src/login.ts'),
  '@klyro/sdk/verify/stellar': path.join(root, 'sdk/src/verify-stellar.ts'),
}
/** The browser preview has no Keychain and no phone passkey: stand-ins, never in a phone build. */
const PREVIEW = process.env.EXPO_PUBLIC_PREVIEW
  ? { 'expo-secure-store': path.join(__dirname, 'preview/secure-store.ts'), 'react-native-passkey': path.join(__dirname, 'preview/passkey.ts') }
  : {}

config.watchFolders = SHARED
const app = path.join(__dirname, 'package.json')
config.resolver.resolveRequest = (context, name, platform) => {
  if (platform === 'web' && PREVIEW[name]) return { type: 'sourceFile', filePath: PREVIEW[name] }
  if (EXACT[name]) return { type: 'sourceFile', filePath: EXACT[name] }
  if (name.startsWith('@klyro/web/')) return context.resolveRequest(context, path.join(SHARED[1], name.slice('@klyro/web/'.length)), platform)
  // A package asked for by a shared file comes from this app's node_modules, not the website's.
  if (!name.startsWith('.') && !path.isAbsolute(name) && SHARED.some((d) => context.originModulePath.startsWith(d))) return context.resolveRequest({ ...context, originModulePath: app }, name, platform)
  return context.resolveRequest(context, name, platform)
}
module.exports = config
