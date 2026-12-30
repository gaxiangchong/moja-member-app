# The simulator console

A page at `/sim` that drives the whole member journey and shows you what the
shop and the member are told at each step. It exists so you can answer
"what actually happens when someone orders a cake?" by clicking, instead of
by reading four services.

It is a development tool. It places orders, moves them through the kitchen and
grants points **without anyone signing in**, so it is locked off by default and
refuses to run in production.

## Turning it on

```
SIMULATOR_ENABLED=true
PAYMENTS_DEMO_MODE=true
OTP_DELIVERY_MODE=mock
OTP_MOCK_FIXED_CODE=123456
```

Then open <http://localhost:3153/sim>.

Only `SIMULATOR_ENABLED` is required. Without the other three the console still
loads and tells you, in its own header, which flows will not complete: without
demo payments a checkout hands off to Xendit, and without mock OTP it cannot
sign a member up.

Two gates keep it off a live host:

- `SIMULATOR_ENABLED` must be explicitly true. Absent means off, and the module
  then contributes no controller at all — `/sim` is a 404, not a guarded route.
- `NODE_ENV=production` refuses regardless, unless `READINESS_ALLOW_UNSAFE=true`
  is also set, the same escape hatch the readiness gate uses for a staging box.

The readiness report fails `simulator_console` as **critical** in production, so
a host that enables it by accident will not boot.

## What it does

The member's own journey runs against the real public API — the same `/auth`,
`/customers/me`, `/payments` and `/rewards-wallet` calls the app makes — so
what you exercise is the product, not a copy of it. `/sim` only covers what a
browser cannot reach for itself:

| It gives you | Because |
| --- | --- |
| the ops queue and status buttons | ops routes are behind the ops key |
| a POS receipt | the SalesPlay webhook is behind its own token |
| reward fixtures and gifting | those are admin screens |
| the notification feed | nothing else records what was sent |
| members / reset | so a run can be cleaned up |

### The flows it covers

**Member** — sign up (real OTP then PIN), sign in by PIN, edit the profile,
save an address, register and forget a phone for push, sign out.

**Ordering** — pick a product, choose in-store, pickup or delivery, pay with a
demo card or from wallet credits, apply a voucher, spend points at checkout,
leave an order unpaid, cancel an order.

**The shop** — see the order arrive in the ops queue, move it through
preparing, ready and completed, or cancel it. The transition rules are the real
ones, so the buttons change with the order's state.

**Money** — top up the wallet, post an in-store POS receipt that earns points.

**Rewards and gifts** — seed the fixtures, spend points on a reward (the
voucher lands in the wallet), spend points at checkout instead, have staff gift
a voucher, make a gift code and redeem it.

**Bento** — load the packages, quote a plan, subscribe and pay.

### The notification feed

Every outbound email, WhatsApp template and push is recorded with its **full
body**, who it was for, and whether it actually went out.

This is the part that works without any credentials. With no Resend key and no
Firebase service account you still see the staff alert, the member's receipt
and each push, each marked *not sent* with the reason. That is deliberate: the
point is to show what the shop and the member would receive, and needing live
third-party credentials to see it would defeat the exercise.

The feed is in memory, capped at 300 messages, and dies with the process.
Nothing is written to the database.

## Cleaning up

Members the console creates are tagged `simulator`. **Reset members** deletes
exactly those, and the schema's cascades take their orders, vouchers, wallets,
devices and ledger rows with them. Members created any other way are never
touched.

Seeded fixtures (two voucher campaigns, a reward-catalog item, a voucher
definition) are left in place: they are shared, and seeding is idempotent.

## Things the console will tell you it cannot do

Each of these is a real shop setting or product rule, not a gap in the tool:

- **Wallet top-up is off.** It ships disabled; turn it on in the admin
  dashboard. The console checks `/payments/xendit/wallet-topup/options` first
  and says so rather than showing a bare 400.
- **"This order needs 2 days' notice."** Whole cakes are a pre-order category.
  The console starts its pickup search at the earliest date the availability
  rules allow, so you should not hit this — if you do, the shop's notice period
  or capacity has changed.
- **"No longer on the shelf"** on an in-store order. In-store reserves *today's*
  stock. Use pickup, or set today's count on the kitchen stock screen.

## There is no member-to-member gifting

"Gift rewards" in this product means three things, and the console covers all
three:

1. a member spends points on a reward, and a voucher lands in their wallet;
2. staff issue a campaign voucher to a member;
3. a member redeems a gift code, which credits their rewards wallet.

A member buying a voucher and sending it to a friend **does not exist** — there
is no API for it. `scripts/loyalty-journey.mjs` records the same gap.

## The scripted journey

`scripts/loyalty-journey.mjs` is the other half of this: a non-interactive
PASS/FAIL run over the loyalty and rewards rules, for CI. Use the console to
explore and to watch notifications; use the script to assert.

## Running it against a live `.env`

The flags above assume a clean dev box. On a machine whose `.env` holds real
credentials — a live Resend key, a SalesPlay token — two more overrides keep a
simulated run from reaching the outside world:

```
RESEND_API_KEY=' '      # a space, not empty: see below
SALESPLAY_ENABLED=false
```

`SALESPLAY_ENABLED` is the one that bites. Sign-up calls `syncToSalesplay`, so
without it **every simulated member is created in the real POS**. The inbound
webhook is gated separately on `SALESPLAY_WEBHOOK_TOKEN`, so turning this off
does not break the console's in-store receipt button — only the outbound push.

The space in `RESEND_API_KEY` is deliberate. `isConfigured()` trims before
testing, so a space reads as unset; but in PowerShell `$env:X = ''` *deletes*
the variable, and dotenv would then load the real key from `.env`. A space is
the value that survives the shell and still counts as absent.

## Testing the Android app against it

The console is server-side, so the Android app is simply another client of the
same API. The useful arrangement is the phone as the member and `/sim` on a
desktop as the kitchen and the notification feed.

Three things have to line up.

**1. The phone must reach the API.** `localhost` means the phone itself, so the
build has to carry the dev machine's LAN address. `npm run build:lan` does
that, reading `client-web/.env.lan.local` — copy `.env.lan.example` and put
your own address in it.

This mode exists because `--mode native` refuses plain http and localhost. That
guard is right for a release build, where a wrong value ships to phones and
costs a new Play release; `lan` is a debug build that never leaves the desk.

**2. Android must allow cleartext.** Since API 28 it refuses plain http. The
permission lives in `android/app/src/debug/`, a source set the manifest merger
applies to debug builds only, so it cannot reach a release APK. Add your
machine to the domain list there as well — it takes a literal address or
hostname, not a CIDR range.

**3. CORS must know the WebView's origin.** The app does not report
`localhost`: with `androidScheme: 'https'` and the Capacitor hostname, every
request carries `Origin: https://app.mojamaison.com`. Add it to
`CLIENT_WEB_ORIGIN` or the app gets nothing but failed preflights.

Then:

```
npm run cap:sync:lan --prefix client-web   # build with the LAN URL and sync
npm run android:open                       # open in Android Studio, run debug
```

### What works on the phone, and what does not

Sign-up through the real OTP flow, PIN login, the catalog, and checkout —
demo payments show an in-app confirm screen instead of opening a Custom Tab,
so an order completes without leaving the app. It then appears in the `/sim`
queue, and the member's view updates as the kitchen moves it.

**Push will not arrive.** There is no Firebase project and no
`google-services.json`, so the app never gets a token and the server has
nothing to send to. The feed still shows each push with its body, marked *not
sent* — the server's decision is verifiable, the phone's tray stays empty.
This is the one thing a real device is most wanted for.

**The deep-link return is not exercised either**, for the same reason the
checkout is convenient: demo mode never opens the Custom Tab. That path needs
a real Xendit test payment.

### One gotcha

A member signed up *on the phone* is not tagged `simulator`, so it will not
appear in the console's picker and **Reset members will not delete it**. Go the
other way: create the member in the console, then sign in on the phone with
that number and PIN `246810`. The phone then drives a member the console
already tracks and can clean up.
