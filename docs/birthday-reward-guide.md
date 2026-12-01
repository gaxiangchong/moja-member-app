# Birthday gift — how it works & how to set it up

## What a member gets

A member receives a **birthday gift of loyalty points** (default **150**) **during their birthday month**.

- **Who:** any member who has set their birthday.
- **What:** loyalty points (amount you choose).
- **When:** only during the member's **birthday month**, and **once per calendar year**.
- **Trigger:** granted automatically the next time the member **updates their birthday** or **opens their profile** during their birthday month. No scheduler/cron needed.

> Interpretation note: this is implemented as **150 loyalty points** credited during the birthday month (the points are only given during that month). If you instead wanted a separate "voucher" object (e.g. a wallet voucher code), tell me and I can switch it.

## The flow

```text
Member sets/updates birthday  (Account → Personal info)
        ↓
If the current month = birthday month, and not already gifted this year:
        ↓
Member is credited the birthday points automatically
        ↓
Shows as "Birthday gift" in their points history
```

If the member sets their birthday in a different month, nothing happens then — the gift is granted the next time they open the app **during their birthday month**.

## How to set it up

One setting in the server's `.env` (already added, set to 150):

```bash
# Loyalty points gifted during a member's birthday month (once per year).
# 0 = disabled.
BIRTHDAY_REWARD_POINTS=150
```

Steps:

1. Open `.env` (`d:\GitHub\moja-member-app\.env`).
2. Set `BIRTHDAY_REWARD_POINTS` to the amount you want (e.g. `150`). `0` disables it.
3. **Restart the backend** (`npm run start:dev`).

## How to test

1. Set `BIRTHDAY_REWARD_POINTS=150` and restart the backend.
2. As a member, set your **birthday to a date in the current month** (Account → edit → save).
3. Check your **points history** — a **"Birthday gift"** entry of 150 points appears, and your balance goes up.
4. Save the profile again / reload — you are **not** credited twice (once per year).

## Rules & safeguards

- **Once per year:** guarded by a ledger entry keyed to the year, so reloading the profile or re-saving won't double-credit.
- **Month-gated:** only credited while the current month matches the birthday month.
- **Non-breaking:** if the grant ever fails, profile load/update still works normally.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|----------------|-----|
| No birthday points | `BIRTHDAY_REWARD_POINTS=0`/unset, or backend not restarted | Set the value and restart |
| No points though it's the birthday month | Birthday not set, or already gifted this year | Confirm birthday is saved; check points history for this year's entry |
| Wanted points in a future month | By design only during birthday month | Member will get it automatically when that month arrives and they open the app |

## Where it lives in the code (for reference)

- Logic: `src/customers/customers.service.ts` → `maybeGrantBirthdayReward`, called from `getProfileBundle` (and thus from `updateMe`).
- Reward label in app: `client-web/src/App.tsx` → `humanizeLoyaltyReason` ("Birthday gift").
- Setting: `BIRTHDAY_REWARD_POINTS` in `.env`.

## Summary

1. Set `BIRTHDAY_REWARD_POINTS=150` in `.env`, restart the backend.
2. Members with a birthday in the current month are credited 150 points automatically, once per year, when they next open the app.

---

# Birthday voucher — who qualifies (tenure gate)

The points gift above is one thing; a **birthday voucher** from a Birthday
campaign is the expensive one. Membership is free, so without a gate someone can
sign up during their birthday month and spend the voucher the same day, then
never come back.

## The setting

**Vouchers → Voucher campaigns → Birthday eligibility**: *Days as a member
before a birthday voucher counts.*

- Default **90 days**. Range 0–365; **0 turns the gate off**.
- Stored in the database (`app_settings`, key `birthday_voucher_gate`), so it is
  shared by every app instance and survives a restart. No `.env`, no redeploy.
- Measured from the member's **signup date** to **today** — not to their
  birthday.

## What it changes

| Where | What happens when the account is too new |
|---|---|
| Daily birthday sweep | No voucher is issued at all, so nothing unusable sits in the wallet. The sweep runs daily, so it is issued as soon as the account is old enough and the birthday is still inside the lead-in. |
| Member app wallet | A birthday voucher that is already there is not listed. |
| Online checkout | Refused, `BIRTHDAY_TOO_NEW`, with the date the account qualifies. |
| Counter (ops queue) | Same refusal, so staff cannot override it by hand. |
| Admin "issue to this member" | Refused, with "They get it automatically once the account is old enough." |

The birthday **window** still applies on top of this: 30 days before the
birthday until 7 days after, unless the campaign sets its own values.

## Worked example (90 days)

- Signs up 1 Jan, birthday 1 Jun → qualifies 31 Mar, voucher appears ~2 May. **Gets it.**
- Signs up 1 Jan, birthday 15 Jan → the account is 14 days old inside the
  window, so **nothing this year**; they get their first one next January.

Tell members this in your own copy ("your birthday treat unlocks after 90 days
as a member") so a missing first-year voucher does not read as a bug.

## The points gift is not gated

`BIRTHDAY_REWARD_POINTS` is deliberately left alone — points cost little and
give a new member a reason to come back. Only the voucher is gated.
