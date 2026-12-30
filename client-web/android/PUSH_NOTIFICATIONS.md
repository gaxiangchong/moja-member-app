# Push notifications (Firebase Cloud Messaging)

What the app sends and receives is built; what is left is the Firebase project,
which only someone with the Google account can create.

## 1. Create the Firebase project

1. <https://console.firebase.google.com> → **Add project**. Use one project for
   the app; Analytics is not needed.
2. **Add app → Android** with package name **`com.mojamaison.member`** (it must
   match `applicationId` in `app/build.gradle` exactly, or the app gets no token).
3. Download **`google-services.json`** and put it at
   `client-web/android/app/google-services.json`.

That file is gitignored. It is not a secret in the usual sense — it ships inside
every APK — but it is per-project configuration, so each environment supplies
its own rather than inheriting one from the repository.

Without the file the app still builds and runs: `app/build.gradle` applies the
Google Services plugin only when it is present. The app simply never receives a
registration token, so no notifications arrive. Nothing errors, which is worth
knowing when push "doesn't work".

### The SHA-1 question

`google-services.json` does **not** need a signing fingerprint for FCM. Add one
in Firebase only if Google Sign-In or Dynamic Links are added later. This is the
opposite of App Links (`APP_LINKS.md`), which does need the release fingerprint.

## 2. Give the server its credential

Firebase console → **Project settings → Service accounts → Generate new private
key**. Set `FCM_SERVICE_ACCOUNT_JSON` (the file, or its base64) on the API, or
the three `FCM_*` fields — see `.env.example`.

Unlike `google-services.json`, this one **is** a secret: it can send a
notification to any device in the project. It belongs only on the server.

## 3. Check it end to end

With both in place:

1. Sign in on the device and place an order. The app asks for notification
   permission at that point, not on launch.
2. Confirm the token reached the API: `GET /customers/me/devices` lists the
   install, with platform and build.
3. Mark the order ready in the ops queue. The notification should arrive, and
   tapping it should open the Orders tab on that order.

If step 2 is empty, the app never got a token: check that the package name in
`google-services.json` matches, and that the device has Google Play Services.
If step 2 lists the device but nothing arrives, the problem is server-side —
the API logs the FCM status for each send under `PushService`.

## Still outstanding

The notification **small icon** is not set. Android requires a white-on-
transparent silhouette; given none, it falls back to the launcher icon, which
the system draws as a white blob. Once the brand silhouette exists, add it as
`app/src/main/res/drawable/ic_stat_notify.xml` and point the manifest at it:

```xml
<meta-data
    android:name="com.google.firebase.messaging.default_notification_icon"
    android:resource="@drawable/ic_stat_notify" />
```

The accent colour beside it is already set to the brand navy.
