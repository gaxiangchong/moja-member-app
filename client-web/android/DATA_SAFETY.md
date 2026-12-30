# Play Data safety declaration

Worked out from the schema and the outbound calls in `src/`, not from memory.
The Data safety form is a **declaration**: a wrong answer is a policy
violation, not a mistake, and Play re-checks it against observed network
behaviour. Re-read this whenever a new third party is added or the schema gains
a personal field.

Last audited **2026-12-30**, against `prisma/schema.prisma` and every outbound
host in `src/`.

## The short version

- The app **collects** personal data, and it is **not** optional for the core
  flow (ordering requires an account).
- Data is **sent off-device** — to our own API, and from there to payment, POS,
  messaging and push providers.
- There is **no analytics or crash-reporting SDK** in the app. `client-web`
  depends on Capacitor, `qrcode`, `react`, `xendit-components-web` and
  `zustand` — nothing that profiles the member. Answer "No" to advertising and
  analytics purposes, and declare no advertising ID.
- **Card details are never collected by us.** Card entry goes through
  `xendit-components-web` in the page, straight to Xendit. The API stores a
  payment reference, amount, channel and status — see `PaymentIntent`. No PAN,
  no CVV, no expiry anywhere in the schema.
- Account deletion: Play requires a way to request it, **in the app and via a
  web URL**. See the gap at the bottom.

## Data types to declare

Each row is collected, sent off-device, and required (not optional) unless
noted. "Why" maps to the form's purpose checkboxes.

| Form category | What it actually is | Why | Notes |
| --- | --- | --- | --- |
| Personal info → Name | `Customer.displayName` | App functionality, Account management | Also sent to Xendit and SalesPlay |
| Personal info → Email address | `Customer.email` | App functionality, Account management | Receipts and order notices; also Xendit, SalesPlay |
| Personal info → Phone number | `Customer.phoneE164` | App functionality, Account management | The account identifier; also the OTP channel |
| Personal info → Address | `Customer.address`, `CustomerAddress.*` | App functionality | Delivery orders only, but stored for all |
| Personal info → Other info | `Customer.birthday`, `gender` | App functionality | Birthday drives a member perk; both optional to the member |
| Financial info → Purchase history | `CustomerOrder`, `CustomerOrderLine` | App functionality | Needed for the Orders screen |
| Financial info → Other financial info | Wallet balance and ledger, loyalty points, vouchers | App functionality | Stored value and rewards |
| Messages → Other in-app messages | Push notifications about orders | App functionality | Order status only |
| App activity → Other actions | `CustomerDevice` (FCM token, platform, build) | App functionality | Only so a notification can reach this install |

Declare **Approximate location: No** and **Precise location: No** — the app
never asks for location. A delivery address typed by the member is Address, not
Location, and the form treats them differently.

### Encryption and deletion

- **"Is data encrypted in transit?" — Yes.** Everything is HTTPS; the native
  build refuses to be built against a non-HTTPS or localhost API
  (`vite.config.ts`), and `allowMixedContent` is false.
- **"Can users request data deletion?"** — see the gap below.

## Third parties that receive member data

Needed for the privacy policy, and for answering honestly about sharing. Each
was confirmed against the code, with what it actually receives:

| Who | What it gets | Where in the code |
| --- | --- | --- |
| **Xendit** (payments) | Name, email, phone, amount; card details go to them directly from the page | `src/payments/xendit-api.service.ts` |
| **SalesPlay** (POS) | First/last name, email, phone, country; order lines and totals | `src/salesplay/salesplay.service.ts` |
| **Meta WhatsApp Cloud API** *or* **Twilio** | Phone number, and the template variables (member name, order number, a short detail) | `src/notifications/whatsapp-messaging.service.ts` |
| **Resend** (email) | Email address, and the receipt or notice content | `src/notifications/email.service.ts` |
| **Google / Firebase** (push) | The device's FCM token, and the notification title and body — which name the order | `src/notifications/push.service.ts` |

Play draws a line between *sharing* ("transferred to a third party") and
*processing on our behalf*. These are service providers acting on instruction,
which generally counts as processing rather than sharing — but it is a
judgement about the contracts, not about the code, so have whoever accepts the
developer agreement make the call. What the code does is listed above so that
call can be made on facts.

## Gaps to close before submission

1. **Account deletion.** Play requires an in-app route *and* a publicly
   reachable web URL to request deletion, for an app with accounts. Neither
   exists: there is no delete-account action in the app and no endpoint behind
   one. This is a Play requirement, not a nice-to-have, and it will block
   release. Deciding it is also not purely technical — a member with a wallet
   balance, issued vouchers and POS receipts cannot simply be `DELETE`d, and
   what is anonymised versus kept for accounting needs a decision from the
   business before any code.
2. **The privacy policy must exist and must match this page.** The in-app links
   now point at `https://app.mojamaison.com/terms` and `/privacy`; those pages
   are not in the repository and must be published before submission.
3. **Re-audit when delivery lands.** The roadmap has Lalamove in scope; there is
   no delivery-provider integration in `src/` today. When one arrives it will
   receive the recipient's name, phone and address, and this table changes.
