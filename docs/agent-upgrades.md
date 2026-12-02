# Agent upgrades (December 2026)

What each KaiseHo agent can now do, where it lives, and how to see it work.

## Saathi (the daily caller)

| Feature | What happens | Code |
|---|---|---|
| Watch-aware chat | `watch_note`: only what differs from *her* usual (short sleep, much less walking, resting heart rate 10+ above normal), asked once as "your watch shows…", never as a diagnosis. | `watch.ts` → `watchNote` |
| People in her life | `people_note`: a person she was worried about, someone she hasn't mentioned in weeks, and, if her circle is shrinking, one gentle idea to reconnect (offering a reminder or a message to family). | `people.ts` → `peopleNote` |
| Missed medicine → reminder | `log_medication` suggests a reminder call at a sensible time (the dose's usual time if it's still ahead, else ~45 min later, never after 10 pm). She says yes → `set_reminder`. | `tools/agentTools.ts` → `reminderOffer` |

## Sehat Didi (health)

| Feature | What happens |
|---|---|
| Fall protocol | Asks: hit your head? can you get up? how long on the floor? Blood thinners come from her medicine list (Ecosprin, Clopidogrel, Warfarin, Apixaban…). Head knock on a thinner, can't get up, or 60+ min on the floor = emergency (family called; she's told not to get up). A head knock otherwise = what to watch for over 24 h. |
| Readings during a symptom | Shaky / sweaty / dizzy and she has a sugar meter or takes diabetes medicine → "please check your sugar now" → `log_vital`. Dizziness / headache and she has a BP machine → BP. |
| New-medicine flag | A new symptom within 14 days of starting a medicine is flagged for the family and the doctor brief ("could they be related?"). It never says "side effect". |

Doctor brief: falls and new-medicine questions go to the top; `symptomChecks` lists the checks.

## Chaukidar (scams)

- **`report_scam_loss`** (she already sent money / shared an OTP, PIN, card, Aadhaar, or installed an app): an urgent alert with a golden-hour checklist matched to what she shared (call 1930, block the card, uninstall the screen-sharing app, lock Aadhaar biometrics, file on cybercrime.gov.in, report the number on Sanchar Saathi Chakshu). If money went, the primary child also gets a briefing **phone call**.
- Every blocked scam alert now has a **"Report the number (Chakshu)"** button.

## Munshi ji (money & paperwork)

- **Ayushman Vay Vandana** (free ₹5 lakh/year hospital cover for everyone 70+): the family is told once when a parent qualifies; Saathi/Munshi ask once whether she has the card (`log_scheme_status`); no/unsure → enrolment steps on Telegram. Dashboard: Life admin → "Health cover for everyone 70+". Claude: `get_scheme_status`.

## Clinic agent

- **Cancel or move** a booked appointment (Saathi `change_appointment`, dashboard Move / Cancel, Claude `change_appointment`). The clinic agent calls with `call_purpose` cancel/reschedule; new tool `confirm_cancellation`. If the clinic can't move it, the original booking stays.
- **Ride to the visit**: "🚗 Book a ride" on the booking card (Telegram + dashboard, Claude `book_ride`) books her saved driver/auto 45 minutes before; Saathi offers it when the visit is within 3 days. Cancelling the visit cancels the ride.
- **After the visit**: the next call asks how it went, what the doctor said and whether medicine changed (`after_visit`). A change asks the family to upload the prescription (KaiseHo never changes medicines from what she says).

## Briefing agent (emergency calls to the family)

- Her son or daughter can say "connect me to her" during the briefing call: a warm transfer to her phone (never offered to the neighbour). Fallback: `connect_me_to_elder` rings them back and joins them.

## Watch safety (background)

Every 5 minutes, on fresh data only (synced within 2 h), 8 am–9 pm her time, once a day per signal:
- **Barely moved**: under 150 steps by 12:30–3 pm on a day she usually walks 2,000+.
- **Heart rate**: the last 20 minutes all above 120 or below 40 bpm.

→ family alert + a check-in call that starts with "how do you feel?" and brings in Sehat Didi if anything's off.

Tests: `apps/server/test/agent-upgrades.test.ts` (16 tests).
