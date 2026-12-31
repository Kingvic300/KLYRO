# Klyro for iPhone and Android

The phone app. Same account, same sign-in and same server as the website. Expo SDK 58, React Native, Expo Router.

It does: create an account and sign in, Home, Send, Receive, Buy with naira, Cash out, Bills, Swap, History, Security (app lock, emergency lock, limits shown), and signing a computer in. Coins on other networks are shown and moved in the web app. Everything else is still in the web app: recovery, devices, claim links, schedules, Klyro ID shop.

## Get the APK

GitHub builds it on every push that touches the app (`mobile` workflow). Open the run, then **Artifacts → klyro-android**, or:

```bash
gh run download --name klyro-android
```

`certificate.txt` beside the APK says which key signed it.

## Passkeys: what must be set, once

A phone gives Klyro's passkeys only to an app that `klyro.usestakesync.xyz` names. The API writes both files from its settings (`docs/NETWORKS.md`), and the website passes them on:

| | Setting on the API server | File it makes |
|---|---|---|
| Android | `ANDROID_PACKAGE=xyz.usestakesync.klyro` and `ANDROID_CERT_SHA256=<the certificate's SHA-256, AA:BB:…>` | `/.well-known/assetlinks.json` |
| iPhone | `IOS_APP_IDS=<Apple team id>.xyz.usestakesync.klyro` | `/.well-known/apple-app-site-association` |

- Until these are set, making an account or signing in fails on that kind of phone.
- Google Play signs again with its own certificate. Add that one too (Play Console → App integrity), with a comma.
- Apple's servers read the file through a cache that can take a day.
- **Never list a debug key's fingerprint.** Everyone has that key. The server refuses the React Native one in production.
- **Never lose the Android signing key.** A new key means a new app to every phone. It is not in this repository. GitHub has it as the secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`, which can't be read back, so keep the original.

## iPhone

GitHub only checks that it compiles and opens on a simulator. To put it on a phone you need a paid Apple Developer account, then `npx eas-cli@latest build --platform ios --profile phone` (no Mac needed). Expo Go can't run this app: it has no passkeys.

## Work on it

```bash
cd mobile && npm install
npm run typecheck && npm test
npx tsx preview/server.ts                                            # a made-up server
EXPO_PUBLIC_KLYRO_API=http://localhost:8799 npm run preview          # the app in a browser, at phone width
npm run android                                                      # on a phone or emulator, needs the Android SDK
```

The browser preview uses stand-ins for the Keychain and the passkey (`preview/`). They are never in a phone build.

- It is its own package, not a workspace of the repository, so the server images don't carry React Native. `sdk/src/verify-stellar.ts`, `sdk/src/login.ts` and a few pure files of `frontend/src/lib` are used from source (`metro.config.js`). Keep those free of browser code.
- Add libraries with `npx expo install <name>`, and look an Expo API up in the docs for this version before using it.
- `ios/` and `android/` are generated. Change `app.json` instead.
- Every payment goes through `components/Review.tsx` and `lib/sign.ts`: the phone works out what the signature would allow and refuses anything else.
- When a payment is sent and no answer comes, the result is **unknown**: say so, never "failed".
- The first opening plays the long intro (`components/Intro.tsx`, times in `lib/intro.ts`); later ones only the blink.
