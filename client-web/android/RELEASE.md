# Releasing to Google Play

Phase D of `docs/android-app-plan.md`. The repository side is done: signing
reads a gitignored `keystore.properties`, the version is single-sourced, and the
Data safety answers are worked out in `DATA_SAFETY.md`. What is left needs a
Play Console account, a keystore, and a machine with Android Studio.

## 1. The upload key

**Read this part twice.** Lose this keystore and the app can never be updated
again under the same listing — not by you, not by Google. The only remedy is a
new listing with a new package name, which means every member reinstalls.

```bash
keytool -genkeypair -v \
  -keystore moja-upload-key.jks \
  -alias moja-upload \
  -keyalg RSA -keysize 4096 -validity 10000 \
  -storetype PKCS12
```

Then:

1. Put the `.jks` **outside the repository**. `.gitignore` covers
   `client-web/android/app/*.jks`, but a file that is not in the tree cannot be
   committed by accident at all.
2. Copy `keystore.properties.example` to `client-web/android/keystore.properties`
   and fill it in. That path is gitignored.
3. Back up the keystore and both passwords somewhere you will still have in two
   years — a password manager, not a laptop. Treat the backup as seriously as
   the original.
4. **Enrol in Play App Signing** when you create the app in the Play Console.
   Google then holds the *app signing* key and yours becomes the *upload* key:
   if the upload key is ever lost, Google can reset it, which is the one escape
   hatch that exists. Without enrolment there is none.

Without `keystore.properties` the project still builds — `assembleRelease`
produces an unsigned artifact and logs why — so CI and a fresh clone are not
blocked on holding the key.

### This is the fingerprint App Links needs

`APP_LINKS.md` is still waiting on a signing fingerprint for
`assetlinks.json`. Under Play App Signing, publish the **app signing** key's
SHA-256, from Play Console → Release → Setup → App signing — *not* the upload
key's. Getting this wrong is the usual reason App Links silently fail to verify,
and it is why the payment return currently falls back to polling.

## 2. Versions

Both live in `android/variables.gradle`:

- `appVersionName` — what the member sees; tracks the member app release.
- `appVersionCode` — a plain counter. Play demands a strictly higher value for
  every upload and never allows one to be reused, including from an upload that
  was discarded. Bump it on every upload, even a re-upload of the same
  `appVersionName`, and never move it back.

`targetSdk` is deliberately not set in `app/build.gradle`, matching the
Capacitor template. AGP 9 defaults an app's `targetSdk` to `compileSdk`
([AGP 9.0 release notes](https://developer.android.com/build/releases/agp-9-0-0-release-notes),
issue #280674230), which is 37 here — comfortably inside Play's target-API
requirement, and it tracks future Capacitor bumps on its own. Confirm it on the
first build: the merged manifest under
`app/build/intermediates/merged_manifests/` states the value, and Play will
also report it at upload. Play raises the minimum every August, so check the
policy page at release time rather than trusting this paragraph.

## 3. Build

```bash
cd client-web
npm run build:native      # Vite build with .env.native (fails if the API URL is wrong)
npx cap sync android
npx cap build android --androidreleasetype AAB
```

The AAB lands in `android/app/build/outputs/bundle/release/`. Upload that, not
an APK — Play requires app bundles.

Check before every upload:

- The bundle was built from `build:native`, so it points at
  `https://api.mojamaison.com` and not at localhost. The build guard in
  `vite.config.ts` enforces this, but confirm the first time.
- `google-services.json` is present, or push notifications silently do nothing
  (see `PUSH_NOTIFICATIONS.md`).
- `https://app.mojamaison.com` is in the API's `CLIENT_WEB_ORIGIN`, or every
  request fails CORS preflight.

## 4. Play Console

1. **Listing**: name, short and full description, feature graphic, and
   screenshots taken from a real device build (Play rejects mock-ups that show
   a device frame around the whole image).
2. **Privacy policy URL** — required, must be publicly reachable and must
   actually describe this app's data handling. The in-app Terms and Privacy
   links now open `https://app.mojamaison.com/terms` and `/privacy` in a Custom
   Tab; **those two pages must exist before submission.** Reviewers do follow
   in-app legal links, and a dead one is a routine rejection.
3. **Data safety form** — answers and their justification are in
   `DATA_SAFETY.md`. Do not fill this in from memory; it is a declaration, and
   a wrong answer is a policy violation rather than a mistake.
4. **Content rating** questionnaire, target audience, ads declaration (there
   are no ads), news/COVID declarations (no).

## 5. Tracks

1. **Internal testing** — up to 100 testers, available in minutes, no review.
   Do the first real-device pass here, including the Phase B items that have
   never run on hardware.
2. **Closed testing** with staff — a full order through the real payment
   provider, and the notification arriving on someone else's phone.
3. **Production** — staged rollout, 20% or so, so a crash shows up before it
   reaches everyone.

First review takes days, not hours, and a first-time developer account can take
longer. Budget for it rather than promising a date.

## Still outstanding before any of this

- **Launcher icons** are Capacitor's default, and the **notification icon** is
  unset. Both need a 1024×1024 brand logo at `client-web/resources/icon.png`
  (see the plan's status note). Play will reject the default Capacitor icon.
- **Nothing has run on a device.** The Phase B smoke test — register, browse,
  cart, pickup slot, pay, order status, collect code, rewards — is the gate for
  everything above.
