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
