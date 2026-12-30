# Android app plan — Capacitor wrap of `client-web`

Written 2026-12-10. Target: Moja Member on Google Play as a native-installable
app, same codebase as the member web app. This is the Phase 5 item from
`docs/october-launch-roadmap.md` §2, where the decision was already taken on
19 Sep 2026: **Capacitor wrap of `client-web`; `mobile/` (Expo) is not developed
further.**

Status: **Phases A–D are built, as far as this repository can take them.** The
shell runs the member web app, and
the five problems in §3 are each addressed: service worker and install banner
skipped on native, token in Preferences, hardware back resolved against the UI,
payment in a Custom Tab with a deep-link return, and the WebView origin fixed.
Order notices also go out as push notifications, to every install the member is
signed in to. Release signing, versioning and the Data safety answers are in
place. Nothing has been compiled into an APK or run on a device yet. Phase E is
still plan only.

**Outstanding from Phase D — needs an account, a key, or a decision:**

- **There is no account-deletion route, and Play requires one** — in the app
  *and* at a public URL — for any app with accounts. It will block release. It
  is not only code: a member with a wallet balance, issued vouchers and POS
  receipts cannot simply be deleted, so what is anonymised and what is kept for
  accounting needs a business decision first. See `DATA_SAFETY.md`.
- **The upload keystore does not exist.** `client-web/android/RELEASE.md` has
  the command and, more importantly, what happens if it is ever lost. Enrol in
  Play App Signing at the same time — that is the only thing that makes a lost
  upload key recoverable, and it is also where the App Links fingerprint comes
  from.
- **`/terms` and `/privacy` are not published.** The in-app links now point at
  the public web host instead of resolving inside the WebView, where they could
  only fail; the pages themselves still have to exist before submission.

**Outstanding from Phase C — needs a Google account or a device:**

- **The Firebase project does not exist.** Someone with the Google account has
  to create it, drop `google-services.json` into `client-web/android/app/`, and
  set `FCM_SERVICE_ACCOUNT_JSON` (or the three `FCM_*` fields) on the API.
  Until then the app gets no registration token and the server sends nothing —
  silently, by design, so a deployment without Firebase behaves exactly as it
  did before. `client-web/android/PUSH_NOTIFICATIONS.md` has the steps.
- **The notification small icon is not set.** Android wants a white-on-
  transparent silhouette; with none it falls back to the launcher icon, which
  the system draws as a white blob. Same missing brand art as the launcher
  icons below, and the manifest comment says where it goes.
- **A tapped notification opens the Orders tab, not the individual order.**
  The payload already carries `orderNumber`, so highlighting that one order
  later needs no server or protocol change — only `OrdersTab`.

**Outstanding from Phase B — needs art or a device:**

- **Launcher icons are still Capacitor's default.** `@capacitor/assets` needs a
  1024×1024 source; the largest brand art in the repo is
  `client-web/public/icons/icon-512.png`, and the 1024px files under
  `mobile/assets` are the stock Expo placeholder, not the brand. Drop a
  1024×1024 logo at `client-web/resources/icon.png`, then
  `npx @capacitor/assets generate --android`.
- **Safe areas and the keyboard need a real screen.** The activity enables
  edge-to-edge, so the app draws under the status bar. `index.html` already sets
  `viewport-fit=cover`, no fixed element anchors to `top: 0` without an inset,
  and the member content container now clears the status bar — but every screen,
  the PIN keypad and the OTP boxes still have to be seen on a device.
- **The member loop end to end on a phone** (Phase B step 7), which is what
  "done" means for this phase.

Decisions taken in Phase A, both permanent:

| | Value | Why it cannot drift |
| --- | --- | --- |
| `appId` | `com.mojamaison.member` | Fixed once the first build reaches Play |
| WebView origin | `https://app.mojamaison.com` | Baked into API CORS, the Xendit registration and the App Links domain |

---

## 1. Why Capacitor, and what it actually means

Capacitor takes the built `client-web/dist` bundle, copies it into a real
Android Studio project, and runs it in a full-screen system WebView with no
browser chrome. The app on the phone is the same React code that runs at the
member web URL; the difference is that it is installed from Play, has an app
icon, can receive push notifications, and can call native APIs through plugins.

What we get from the existing codebase, unchanged:

| Already in place | Why it matters for Android |
| --- | --- |
| `client-web` is a plain Vite SPA (React 19, no router, tab state in `App.tsx`) | Builds to static files — exactly what Capacitor needs as `webDir` |
| PWA work done in Phase 0.3 (manifest, icons 192/512/maskable, `sw.js`) | Icons and splash source art are already generated; reusable for Android densities |
| All business rules server-side; API over `VITE_API_BASE_URL` | No logic to port. The app is a client of the same NestJS API |
| Session token in `localStorage` only (`moja_access_token`), drafts in `sessionStorage` | Matches the roadmap's "don't rely on localStorage for anything but session token / draft cart" guidance |
| `resolveApiAssetUrl()` already absolutises image paths against the API base | Images will not break when the page origin stops being the web host |

So the work is **not** a rewrite. It is a shell, a small platform-adapter
layer, and about five places in `client-web` that assume "I am a page in a
browser tab on the member web domain".

### The honest cost

Roadmap estimate was 1–2 weeks. That holds for a first internal-testing build.
Budget 2–3 weeks to a Play production release, because the slow parts are not
code: Play Console setup, app signing, data-safety declaration, and the first
review round.

---

## 2. Folder structure

### Recommendation: Capacitor lives inside `client-web/`

```
moja-member-app/
├─ src/                          NestJS API (unchanged)
├─ client-web/                   member web app — becomes the Android app too
│  ├─ src/
│  │  ├─ platform/               NEW — the only native-aware code
│  │  │  ├─ index.ts             isNative(), platform()
│  │  │  ├─ storage.ts           token/draft storage (Preferences on native)
│  │  │  ├─ externalUrl.ts       open payment/redirect URLs correctly
│  │  │  ├─ backButton.ts        Android hardware back
│  │  │  ├─ deepLinks.ts         appUrlOpen → ?ref=, payment return
│  │  │  └─ push.ts              FCM permission, token, notification taps
│  │  ├─ api.ts                  edited: storage via platform/storage, devices
│  │  ├─ App.tsx                 edited: back button, deep links, invite URL,
│  │  │                          push registration and the permission ask
│  │  └─ … (everything else untouched)
│  ├─ public/                    manifest + sw.js stay (web only)
│  ├─ dist/                      Vite output = Capacitor webDir
│  ├─ capacitor.config.ts        NEW
│  ├─ android/                   NEW — generated, committed (see below)
│  │  ├─ app/
│  │  │  ├─ build.gradle         versionCode / versionName live here
│  │  │  ├─ google-services.json gitignored — still to be supplied
│  │  │  └─ src/main/
│  │  │     ├─ AndroidManifest.xml
│  │  │     └─ res/              launcher icons, splash, colors
│  │  ├─ build.gradle
│  │  └─ variables.gradle        minSdk / compileSdk / targetSdk
│  ├─ resources/                 NEW — icon.png + splash.png source art
│  ├─ .env.production            existing, committed (web build)
│  ├─ .env.native                NEW, committed — public URLs only
│  └─ package.json               + @capacitor/* deps, + cap:* scripts
├─ mobile/                       DELETE (dead Expo scaffold)
└─ docs/android-app-plan.md      this file
```

**Why inside `client-web/` rather than a separate top-level package:** Capacitor's
`webDir` is a path relative to the config file, its CLI expects to run in the
package that owns the web build, and `npx cap sync` must run after every
`npm run build`. Putting it anywhere else means a cross-package relative
`webDir`, a second `npm install`, and two places to keep the version number
straight. The Android project is a *build artifact of the web app*, so it
belongs with it.

**Alternative considered — a root `app-shell/` package** with
`webDir: '../client-web/dist'`. Cleaner separation if we ever ship a second
web app through the same shell, which is not on any roadmap. Not worth the
friction now.

### Commit `android/` or generate it?

Commit it. Capacitor's `android/` is a real Gradle project that we will hand-edit
(manifest intents for deep links, splash theme, signing config, FCM). Regenerating
loses those edits. Gitignore only the generated and secret parts:

```gitignore
# Capacitor Android — generated/secret
client-web/android/app/build/
client-web/android/build/
client-web/android/.gradle/
client-web/android/local.properties
client-web/android/app/src/main/assets/public/
client-web/android/app/src/main/assets/capacitor.config.json
client-web/android/app/google-services.json
client-web/android/app/*.keystore
client-web/android/app/*.jks
client-web/keystore.properties
```

`assets/public/` is the copied web bundle — never commit it; `npx cap sync`
regenerates it from `dist`.

---

## 3. The five real code problems

These are the things that will actually break, found by reading the current
code. Everything else is plumbing.

### 3.1 Page origin — decide the WebView hostname first ★ blocking

In the WebView the app is not served from the member web domain. By default
Capacitor Android serves it from `https://localhost`. That single fact touches
four things:

- **CORS** — `src/main.ts` builds the allowlist from `CLIENT_WEB_ORIGIN` /
  `MEMBER_APP_PUBLIC_URL`. The app's origin must be on it or every API call
  fails preflight.
- **Xendit Components** — `payments.service.ts:255` throws
  `XENDIT_COMPONENTS_HTTPS_ORIGIN_REQUIRED` unless the origin is HTTPS, and the
  origin must be registered with Xendit. `https://localhost` is HTTPS but is
  unlikely to be accepted as a registered merchant origin.
- **Android App Links** — the `assetlinks.json` that makes `https://…/?ref=CODE`
  open the app is hosted on a real domain.
- **`buildInviteUrl()`** (`App.tsx:1309`) builds the referral link from
  `window.location.origin` — on native that would produce a `localhost` link
  that no one else can open.

**Decision to make now:** set a custom hostname in `capacitor.config.ts` so the
WebView origin is our own domain, e.g.

```ts
server: { androidScheme: 'https', hostname: 'app.mojamaison.com' }
```

The app then runs at `https://app.mojamaison.com` *from local files* (no network
hit for the shell), which is a legitimate registrable origin for Xendit, matches
the App Links domain, and is one clean entry to add to `CLIENT_WEB_ORIGIN` and
`XENDIT_COMPONENTS_ORIGINS`. Pick the hostname before any other work — it is
baked into server env, Xendit dashboard config, and the manifest.

Server-side changes needed: add the app origin to `CLIENT_WEB_ORIGIN` and
`XENDIT_COMPONENTS_ORIGINS`; leave `MEMBER_APP_PUBLIC_URL` pointing at the real
web host so payment redirect and receipt links stay web-openable.

### 3.2 Payment redirect ★ blocking

`ShopFlow.tsx:1360` and `TopUpScreen.tsx:130` do:

```ts
window.location.href = result.redirectUrl;
```

Inside the WebView that navigates the app itself to Xendit and the member is
stranded there — no back, and when Xendit redirects to `MEMBER_APP_PUBLIC_URL`
the WebView ends up on the *website*, outside the app, with the native session
left behind.

Fix: route both through `platform/externalUrl.ts`.

- Web: unchanged `window.location.href`.
- Native: `@capacitor/browser` `Browser.open({ url })` — a Custom Tab over the
  app, which keeps the app alive underneath.
- Return path: Xendit redirects to a URL on the App Links domain carrying the
  order/intent reference; the OS hands it to the app as an `appUrlOpen` event;
  `platform/deepLinks.ts` closes the Custom Tab and routes to the order screen.
- Belt and braces: `payments/pendingPayment.ts` already persists the pending
  payment, and the orders tab already polls. So even if a deep link is missed,
  resuming the app re-reads the pending payment and the server (webhook-confirmed,
  idempotent `PaymentIntent`) is the source of truth. **Verify this fallback
  works before relying on deep links** — it is the safety net for the whole
  payment flow on Android.

### 3.3 Service worker must not run in the shell

`lib/pwa.ts:18` registers `/sw.js` on any production build. In the WebView the
shell is already local files; a network-first-navigation service worker on top
of that is at best pointless and at worst serves a stale shell that `cap sync`
just replaced. Guard it with `isNative()`, and hide `InstallBanner` on native
(an "add to home screen" prompt inside an installed app is nonsense).

### 3.4 Android hardware back button

`client-web` has no router — screens are React state in `App.tsx`, with
`history.replaceState` used only to clean query params. With no handler, the
hardware back button closes the app from any screen, including mid-checkout.

Fix: `platform/backButton.ts` subscribes to `@capacitor/app`'s `backButton`
event and calls a navigation callback that `App.tsx` provides, mapping it to
the existing screen/tab state (checkout step → cart → shop → home, then
`App.exitApp()` only at the home tab, ideally behind a "press again to exit"
toast). This is the one place where the lack of a router costs us real work.
A small explicit screen stack in `App.tsx` is enough — do not introduce
react-router for this.

### 3.5 Token storage and session longevity

`api.ts` keeps the token in `localStorage`. That works in a WebView, but Android
can clear WebView storage under pressure and clearing app data wipes it, which
logs the member out silently. Move token reads/writes behind
`platform/storage.ts`: `@capacitor/preferences` (native `SharedPreferences`) on
native, `localStorage` on web. `getToken()` becomes async, which touches
`authorizedFetch` and every caller in `api.ts` — mechanical, but it is the
largest single diff in this project, so do it in its own commit.

Keep the draft cart and pending-payment records in `sessionStorage` /
`localStorage` as they are; losing a draft is harmless.

---

## 4. Phases

### Phase A — Shell up and running (2–3 days)

1. Decide the app hostname (§3.1) and the package id (`com.mojamaison.member` —
   permanent, cannot be changed after the first Play upload).
2. `npm i @capacitor/core @capacitor/cli @capacitor/android` in `client-web`;
   `npx cap init`; `npx cap add android`.
3. `capacitor.config.ts`: `webDir: 'dist'`, `androidScheme: 'https'`, hostname,
   `@capacitor/splash-screen` and `@capacitor/status-bar` config.
4. `client-web/.env.native` with the production `VITE_API_BASE_URL` and a new
   `VITE_PUBLIC_WEB_URL` (for share/invite links, §3.1). **A native build must
   never pick up a localhost API base** — a shipped APK pointing at localhost is
   a dead app, so make the native build script fail loudly if the var is unset,
   the same way `env.ts` already guards production web builds.
5. Scripts in `client-web/package.json`:
   `build:native` (`vite build --mode native`), `cap:sync`
   (`npm run build:native && npx cap sync android`), `cap:open`, `cap:run`.
   Mirror as `android:*` in the root `package.json` next to `client:*`.
6. Add the app origin to `CLIENT_WEB_ORIGIN` on the dev/staging API; run on an
   emulator; confirm login, catalog, and the member profile load.

**Done when:** WhatsApp OTP login → PIN → home → shop catalog all work on an
emulator against staging.

### Phase B — Make it behave like an app (3–5 days)

1. `platform/` adapter layer; `isNative()` guards for the service worker and
   install banner (§3.3).
2. Token storage via Preferences (§3.5) — own commit.
3. Hardware back button (§3.4).
4. Payment through `@capacitor/browser` + deep-link return, and verify the
   pending-payment fallback (§3.2).
5. App Links: `AndroidManifest.xml` intent filter for the hostname; publish
   `/.well-known/assetlinks.json` from the API or web host with the release
   signing fingerprint; `?ref=` referral links then open the app.
6. Native polish: safe-area insets (status bar / gesture nav overlap the
   current fixed headers and bottom tab bar — check every screen), keyboard
   behaviour on the PIN keypad and OTP boxes, splash screen, launcher icons
   (adaptive, from `resources/icon.png`), `StatusBar` colour to match the brand.
7. Smoke-test the full member loop on a real device: register → browse → cart →
   pickup slot → pay (Xendit sandbox) → order status → collect code → rewards.

**Done when:** the Phase 1 acceptance path from the launch roadmap passes on a
physical Android phone.

### Phase C — Push notifications (2–4 days) — **built**

The reason to have an app at all, per the roadmap: order-ready notifications
without depending on WhatsApp template approval.

1. ~~Firebase project~~, `google-services.json` (gitignored),
   `@capacitor/push-notifications`. The plugin is in and the Gradle side is
   wired; **the Firebase project itself is still to create** — see the status
   note at the top and `client-web/android/PUSH_NOTIFICATIONS.md`.
2. **Done.** `POST|DELETE|GET /customers/me/devices` (under the existing
   `customers` prefix, not a bare `/me`), backed by a `customer_devices` table.
   The FCM token is the row's identity and is unique across members, so a phone
   that signs in as someone else stops notifying whoever had it before.
   De-registered on sign-out.
3. **Done.** `OrderNotificationService` pushes alongside the WhatsApp/email
   notice — including on `placed`, where no message is sent at all because the
   receipt email is the confirmation. The returned channel still names the
   messaging channel only. Tokens FCM reports as dead are deleted; a push that
   fails never affects the message or the order.
4. **Partly.** The payload carries `tab=orders` and `orderNumber`, replayed
   through the same query-parameter handling as an App Link, so a tap opens the
   Orders tab. It does not yet highlight the individual order.
5. **Done.** Declared in the manifest, requested after the member's first paid
   order, and remembered so a refusal is not re-asked.

Notes on what was not used:

- **No Firebase Admin SDK.** The server mints its own OAuth2 token from the
  service-account key with `node:crypto` and posts to the FCM HTTP v1 API. The
  whole need is one signed JWT and one POST; the SDK would be a large
  dependency to do exactly that.
- **Push is native-only.** The web app keeps its service worker and its install
  prompt; asking a browser for notification permission on top of that is how a
  site gets muted. Every function in `platform/push.ts` is a no-op on web.

### Phase D — Play release (3–5 days, mostly waiting) — **repo side built**

1. **Done, minus the key itself.** `app/build.gradle` reads a gitignored
   `keystore.properties` (`keystore.properties.example` shows the format) and
   signs the release build from it. Both the file and `*.jks` are gitignored,
   and the config is conditional: without a key the project still builds and
   says why, so CI and a fresh clone are not blocked. Generating the keystore
   and enrolling in Play App Signing is in `RELEASE.md`.
2. **Done.** `appVersionName` and `appVersionCode` are single-sourced in
   `variables.gradle`, where `App.getInfo()` and the Play upload both see the
   same value. The scheme is written down next to them.
3. **Confirmed.** AGP 9 defaults an app's `targetSdk` to `compileSdk`, which is
   37 here, so the Capacitor template's omission is correct and nothing needs
   setting. `RELEASE.md` records how to verify it on the first real build.
4. **Answers prepared.** `DATA_SAFETY.md` works the form out from the schema
   and every outbound call in `src/`: what is collected, what each of Xendit,
   SalesPlay, Meta/Twilio, Resend and Firebase actually receives, and why card
   details are not ours to declare. It also names the account-deletion gap.
5. Internal testing track → closed testing with staff → production.
6. `npx cap build android --androidreleasetype AAB`, upload, iterate on review
   feedback.

Also done here, because a release is where they would have bitten:

- **The session token is excluded from Android backup and device transfer.**
  `allowBackup` is true, so the Preferences file holding the token would have
  been copied to Google Drive and restored onto a different phone — signing
  that phone in as the member with no authentication, because a bearer token is
  all it takes. Both `backup_rules.xml` (API 26–30) and
  `data_extraction_rules.xml` (API 31+) exclude it; nothing else is excluded.
- **The in-app Terms and Privacy links** resolved against the Capacitor origin,
  which serves only bundled assets, so inside the app they could not load at
  all. They now open the public web host in a Custom Tab.

### Phase E — Housekeeping

- Delete `mobile/` (tracked Expo scaffold, superseded 19 Sep) and the
  `mobile:start` script in the root `package.json`. Do it as one commit with a
  message pointing at the roadmap decision, so the history explains itself.
- Add the native build to whatever CI exists so `dist` and `android/assets`
  cannot drift.
- Update `README.md` and `docs/DEPLOYMENT.md` with the native build/release
  steps and the new env vars.

---

## 5. iOS

Deliberately out of scope here. Everything in Phases A–C except the Gradle and
Play specifics is shared — `npx cap add ios` plus APNs config and Apple review
is roughly another week on top, and it needs a Mac. The `platform/` layer should
be written platform-agnostic (`Capacitor.getPlatform()`, not
`isAndroid()`) so iOS is additive.

---

## 6. Risks

1. **Xendit origin registration** for the app hostname (§3.1) — if Xendit will
   not register a non-web-served origin, the fallback is to keep card entry in
   the Custom Tab on the real web domain rather than embedding Components in the
   app. Confirm this with Xendit **before** Phase B, because it changes the
   payment design, not just a config value.
2. **Keystore loss** — unrecoverable. Back it up off-machine on day one of
   Phase D.
3. **Async token storage** (§3.5) touches most of `api.ts` (1,573 lines). Keep
   it isolated and run the full member loop after it.
4. **Play review** on a first submission for an app that takes payments and
   personal data: expect at least one round. Submit to internal testing early so
   the account and declarations are settled before the production push.
5. **Two shells, one bundle** — a web deploy no longer automatically reaches app
   users; they update through Play. Anything that must change in lockstep
   (API-breaking changes) now needs the API versioning (`/v1`) the roadmap
   already recommends.
