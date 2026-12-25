# App Links — publishing `assetlinks.json`

`AndroidManifest.xml` claims `https://app.mojamaison.com` with
`android:autoVerify="true"`. Android only honours that claim if the domain
vouches for this app in return, by serving a Digital Asset Links file. Until it
does, verification fails and those URLs keep opening the browser — the app
still works, it just does not receive deep links, so a payment return falls
back to the pending-payment poll.

## What has to be served

`https://app.mojamaison.com/.well-known/assetlinks.json`

- over HTTPS, with no redirect (Android does not follow one here),
- `Content-Type: application/json`,
- reachable without authentication.

Start from `assetlinks.template.json` in this folder and replace the
fingerprint.

## Which fingerprint

The one Android sees at install time, which is **not** the local debug key and
usually **not** the upload key either:

- **Enrolled in Play App Signing** (the default, and what Phase D does): Google
  re-signs the app, so the fingerprint to publish is the **app signing key**
  from Play Console → Test and release → Setup → App integrity. Publishing the
  upload key's fingerprint instead is the usual reason verification silently
  fails.
- **Local release keystore, not enrolled:**
  ```
  keytool -list -v -keystore <release.keystore> -alias <alias> | grep SHA256
  ```

To test deep links from a debug build before release, add the debug key's
fingerprint as a second entry in the same array — the file accepts several, so
debug and release can both be listed:

```
keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android
```

## Checking it worked

```
adb shell pm get-app-links com.mojamaison.member
```

`verified` means the OS accepted the claim. After fixing the file, force a
re-check with:

```
adb shell pm verify-app-links --re-verify com.mojamaison.member
```

Google's own checker is also useful while the file is being set up:
`https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://app.mojamaison.com&relation=delegate_permission/common.handle_all_urls`
