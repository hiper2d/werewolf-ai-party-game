# Plan: detecting duplicate accounts (signals, keys, algorithm)

Status: design agreed with Alex in conversation on 2026-11-29. Partly built (see "Built and
not built"); the built part is switched off together with credits (`creditsOn: 0`).
"Decisions" is what Alex said, "Open questions" is still his call, the rest is how the code
would carry it. Builds on `docs/plan-multi-account-linking.md` (2026-10-30, the reqacc ring
and the first fingerprint plan) and on the free-credits work (`app/utils/credits.ts`,
`app/api/credits.ts`, CLAUDE.md "Free credits" and "Browser signals").

## Goal

One person should get the free credit once, however many accounts they make. Where we can
tell two accounts are one person, they share one credit. Where we cannot tell at all, the
loss is capped by what free credit can buy, not by detection.

## Decisions (Alex, 2026-11-29)

1. **Three kinds of player.**

   | | Guest | Free | Paying |
   |---|---|---|---|
   | Who | no account | signed in, never paid | has made a real payment |
   | Money | trial cap per guest (`guestSpendUSD`, 2) | $3 once at first sign-in, then $5 once through Discord | own prepaid balance |
   | Play | one starter game, day 1 and night 1 | today's Free limits | everything unlocked |

2. **Free credit does not unlock paid features.** The two tiers stay in the code but are not
   shown as a choice. The $3 and the Discord $5 play under the Free limits (model bands,
   paid-only models locked, 5 games a day). Adding money unlocks the account fully.
3. **Out of credit:** buy credits, or join Discord and ask Marlow for $5 (the `/credits`
   command, once per game account and once per Discord user).
4. **Duplicate accounts share the same credit.**
5. Detection should run **at registration**, in the game, not only in Marlow's daily report.

## Signals

A signal is one raw fact. Three sources: the browser (a script on every page asks it, no
permission prompt; `collect-browser-signals.ts`), the network (Vercel's edge writes the
client IP and its geo into request headers), and the sign-in.

Everything from the browser is self-reported: Brave fakes part of it on purpose, and anyone
determined can fake all of it. The server cleans the values but cannot verify them.

| Signal | Source | Collected today | Survives a private window | Real in Brave | Used in |
|---|---|---|---|---|---|
| OS family | browser | yes | yes | yes | soft key |
| System timezone | browser | yes | yes | yes | soft key |
| Languages | browser | yes | yes | first one only (to verify) | soft key (first language) |
| Phone or desktop, touch points | browser | yes | yes | yes | soft key |
| Browser family | browser | yes | yes | yes | compared beside the soft key |
| Graphics card | browser | yes | yes | no ("Brave") | machine key |
| Screen, colour depth, pixel ratio | browser | yes | yes | partly (to verify) | machine key |
| Cores, memory | browser | yes | yes | no | machine key |
| Canvas hash | browser | yes | yes | no | full hash only |
| OS version, browser version | browser | yes | yes | yes | full hash only (change with updates) |
| Installed fonts | browser | no | mostly | no | setup key |
| System voices | browser | no | mostly | to verify | setup key |
| Audio fingerprint | browser | no | yes | no | setup key |
| Graphics details (features, limits) | browser | no | yes | no | setup key |
| Android device model | browser | no | yes | to verify | machine key on phones |
| CPU architecture | browser | no | yes | yes | soft key, small gain |
| Device counts, display preferences, keyboard layout, ad blocker | browser | no | yes | mixed | not worth adding |
| Real IP behind a proxy (WebRTC) | browser | no | yes | no | left out: too intrusive |
| Browser id | cookie + local storage | yes | no (inherited by IP within 12 h) | yes | compared directly |
| IP address | network | yes | yes | yes | compared directly |
| City and timezone of the IP | network | yes | yes | yes | VPN mark |
| Type of network of the IP (mobile carrier, datacenter, other) and the owner's AS number | network | yes, since 2026-12-05 (a table shipped with the app; Vercel has no header for it) | yes | yes | says when the IP sign counts; VPN mark |
| Email address | sign-in | yes | yes | yes | sibling name |
| Provider, provider's permanent id | sign-in | no | yes | yes | to store |
| GitHub account creation date, repositories, followers | sign-in | no | yes | yes | account age |

Google gives nothing about account age. Most players sign in with Google.

## Keys

A key is a group of signals hashed into one value. The analysis compares keys, never single
signals.

| | Soft key | Machine key | Setup key |
|---|---|---|---|
| Made of | OS family, timezone, first language, phone or desktop, touch points | soft key + graphics card, screen, cores, memory | machine key + fonts, system voices, audio fingerprint, graphics details |
| Answers | the same kind of setup in the same region? | the same model of computer? | the same person's computer? |
| Stable over time | almost always | very (survives a browser update, same across browsers on one machine) | less (a new app brings fonts) |
| Survives Brave | yes | no | no |
| Strong on a PC with a named graphics card | no | yes | yes |
| Strong on a Mac | no | no | probably (not measured) |
| Strong on a phone | no | no | no |
| Exists | no | yes (`machineSignalKey`, `machineHash`) | no |

Three inputs are compared directly, without a key: the **browser id** (a random value the
server issued to the browser, in an httpOnly cookie mirrored to local storage; it identifies
a browser, not a user, and guests have one too), the **IP**, and the **sibling name** (the
email's stem without its trailing number, `handleStem`).

So the algorithm has six inputs: three keys and these three.

## Signs and their strength

A sign is a match on one input against an OLDER account. A strong sign practically never
matches between strangers. A weak sign often does, so it cannot link alone.

| Sign | Strength |
|---|---|
| Same browser id | strong |
| Machine key, PC with a named graphics card, other browser seen within 72 h | strong |
| Setup key | strong, if the data supports it |
| Brave's fake values matching within one browser session | strong (random values do not match by chance) |
| Machine key on Apple hardware or a phone | weak |
| Same IP within 7 days | weak; NOTHING on a shared address (a carrier's IPv4, a datacenter's) |
| Sibling name within 30 days | weak |
| Soft key shared by few accounts | weak, independent of IP |
| Soft key shared by many accounts | nothing |
| Different OS family or timezone, against a candidate found by IP | cancels the IP sign |

IP and a common soft key are NOT independent (one home shares the address, the timezone,
the language and usually the browser), so that pair never counts as two.

## Device classes

`isGenericMachine` already separates the first class from the rest.

| Class | What can be used |
|---|---|
| PC with a named graphics card | everything; the machine key alone links |
| Mac | machine key weak; needs the setup key or a second sign |
| Phone | all fingerprints weak; browser id and IP carry it |
| Brave (or any browser that fakes the card) | soft key, browser id, IP |
| Unverifiable | nothing to match (below) |

## The algorithm

Runs in the game on a new account's first page load (not in the OAuth callback: the
browser's signals arrive only from the page). About ten Firestore reads, once per account.
The first step that decides, wins.

1. **Same browser id as an older account: linked.**
2. **Classify the device** (table above).
3. **Machine key matches an older account's browser:** PC seen within 72 h: linked. Mac or
   phone: one weak sign.
4. **Setup key matches: linked.**
5. **Collect the weak signs:** IP within 7 days, sibling name, a rare soft key. A different
   OS family or timezone cancels the IP sign. An IP that strangers share (a mobile carrier's
   IPv4 address, a datacenter's) is no sign at all, and no id is inherited from it (built
   2026-12-05, see "Network type").
6. **Two independent weak signs: linked. One: flagged only.**
7. **Nothing matched.** With two of these marks the account is UNVERIFIABLE: no browser id
   and nothing to inherit; Brave; system timezone unlike the IP's; a datacenter IP.
   Otherwise it is an ordinary new account.
8. **A brand-new, empty GitHub account** is unverifiable whatever else is true.

The result (linked accounts, which signs matched, the class, when) is stored on the account
whether credits are on or off. What is done with it is a separate, switched step.

### Evidence that appears later

Someone registers on a VPN in a private window and passes as new, then a week later signs in
from their usual browser. The browser id now ties two accounts, after the decision.

- **The game re-checks the strong sign at every sign-in:** if the browser's record lists an
  older account this one is not linked to, link them then (one read).
- **Marlow's daily pass** covers the weak combinations, reports late links, lists the
  flagged and unverifiable accounts, and catches patterns across many accounts.

### What each case ends up as

| Who | Caught at | Result |
|---|---|---|
| Second account, same browser | 1 | shares credit |
| Private window, same network, same day | 1 (IP inheritance) | shares credit |
| Another browser on the same PC | 3 | shares credit |
| Another browser on the same Mac | 4 if the setup key works, else 6 with the IP | shares credit |
| Same Mac with a VPN | 4 only | shares credit, or missed |
| Numbered accounts on a VPN (the reqacc ring) | 6: sibling name + machine or rare soft key | shares credit |
| Brave + VPN + private window | 7 | unverifiable |
| Second machine + VPN | 7 if the VPN shows | unverifiable, or missed |
| Two people in one home | 5: same IP, usually another OS or machine | flagged at most |

## What the result does

- **Linked:** no credit of its own; the account spends from the oldest linked account's
  balance. (Today's code only denies the duplicate its own amount.)
- **Flagged:** full start, listed by Marlow.
- **Unverifiable:** a smaller start (proposed $1), the rest through Discord.
- **Ordinary:** $3.

Brave + VPN + private window beats every key, and so does a second machine on a VPN. The
last defence is therefore not detection: whoever gets past everything gains one restricted
start per fresh Google account, and $5 more only per fresh Discord account.

## Built and not built

Built (most of it behind `creditsOn`):
- browser id with the 12 h same-IP inheritance (`device-actions.ts`, `device-utils.ts`);
- signal collection and the machine key and full hash, last 5 vectors per device,
  `fingerprints/{machineHash}`;
- `ips/{ip}`, `users.handleStem`;
- the decision at registration: `gatherCreditEvidence` + `decideSignupCredit` (device →
  deny; two of machine / IP / sibling → deny; specific machine within 72 h → deny; one weak
  → flag), `creditEvents`, the Discord claim;
- Marlow's daily cluster report;
- the type of network of an IP, stored on the device, the IP record and the account, and
  the rule that a shared address links nobody (2026-12-05, "Network type" below);
- `scripts/fingerprint-read.ts`, the read-only look at the stored fingerprints (below).

Built 2026-12-05, second slice (local commit, credits still off; CLAUDE.md "Free credits"
has the mechanics): items 1, 3, 4, 5, 7 and the amounts of 8 below, with the three proposals
of the fingerprint read taken as agreed (Alex did not object): the soft key is only a veto
on the IP sign, a fresh browser is not an unverifiable mark, the PC machine rule is recorded
and not acted on. A dry run over production the same day: of 36 accounts created in 14 days,
32 ordinary, 3 linked (all by the browser id), 1 unverifiable; 11 browsers hold two or more
accounts (7 with two, 3 with three, 1 with six), which the re-check at sign-in will link.

Decisions made while building, for Alex to confirm:
- A link found late sets the NEWER account's remaining credits aside and never reduces the
  older account's (a wrong link then costs the older person nothing).
- An account's own credits (a grant by hand, the Discord claim) are spent before the shared
  ones, so the postponed Discord question needed no code now.
- An account that paid keeps a "Switch to Free" button, and a Free account with money on the
  balance a way back; whether one payment unlocks for good is still open (question 6, second half).
- Accounts that pressed the old free Upgrade button stay Paid with an empty balance (they
  cannot play until they add money or switch to Free); nothing was migrated.

Still to build: 2 is dropped (no soft-key record), 6, 9, the Discord part of 8, `creditsOn: 1`,
Marlow's digest learning the new event kinds, the split bill.

To build (the list as planned):
1. Detection split from the credit decision: always runs, result stored on the account.
2. Soft key, with a record per key and its account count; the mismatch veto.
3. Linked accounts share one balance (the spending path: `recordSpend`,
   `assertFreeSpendWithinLimit`, the profile and popup amounts).
4. The re-check at sign-in.
5. The unverifiable class: the timezone mismatch mark, the datacenter mark, the smaller start.
6. Store the provider and its permanent id; for GitHub the creation date and counts.
7. "Paying" = a real Stripe payment (`stripe_events` or a paid balance), not the tier
   switch; remove the free Upgrade button; hide the tier choice.
8. `signupCreditUSD` 5 → 3; Discord one-time setup; `creditsOn: 1`.
9. Setup key: collect fonts, voices, audio first, measure for a few weeks, then decide.

Before 2, 5 and 9, read the fingerprints stored since 2026-11-21 (first read 2026-12-05, below): how many accounts share a
machine key per class, how many share each soft key, how many new accounts would have been
unverifiable. The thresholds ("few" accounts on a soft key, the smaller start) come from that.

## Network type (built 2026-12-05)

Advice Alex received and decided to follow: read the type of network behind an IP. Code:
`app/utils/network-type.ts` (the rules, pure), `app/utils/network-lookup.ts` (the lookup),
`app/utils/network-table.generated.ts` (the table), `scripts/build-network-table.ts`.

- **Three types.** `mobile` (a carrier), `datacenter` (hosting, a VPN exit, a relay such as
  iCloud Private Relay), `other` (a home line, an office, a university, or a network
  nobody typed: the free data cannot split these).
- **Where it comes from.** A table of address ranges built from iptoasn.com (public domain:
  every routed range with its owner's AS number and name) and two public lists of hosting
  networks, sorted by `classifyNetworkOwner`: listed hosting ASNs, the big clouds and relay
  networks named by hand, words in the owner's name ("hosting", "cloud", "mobile",
  "cellular"), a few carriers named by hand. Only mobile and datacenter ranges are kept
  (60,155 IPv4 and 17,213 IPv6 ranges, 1.5 MB in the bundle, decoded on the first lookup).
  No address leaves the server. Re-run the build script every few months.
- **The rule (`ipIsShared`).** A datacenter address, and a carrier's IPv4 address, say
  nothing about who is behind them. For such an address: a browser with no id does NOT
  inherit the device seen from it (`registerDevice`), and it is not a same-IP sign for the
  sign-up credit (`gatherCreditEvidence`). A carrier's IPv6 address is the phone's own and
  still counts (Vercel passes IPv4 only today, so this branch waits for IPv6).
- **What is stored.** `devices/{id}.network`, `ips/{ip}.network`, `users.lastNetwork`
  (`{type, asn?}`), and `network` on the sign-up `creditEvents` row and
  `signupCreditInfo`. The datacenter mark of the unverifiable class reads from this; the
  class itself is still to build.
- **Operators that sell mobile and home lines under one name** (Vodafone, Orange,
  Telefonica) stay `other`: there the IP counts as before.

Read on production, 2026-12-05 (244 browsers with a fingerprint since 2026-11-26):
other 188, datacenter 37, carrier IPv4 19. Phones: 53 / 10 / 11. Browsers with an
account: 23 / 1 / 4. Of the 48 software-rendering browsers left out as crawlers, 34 are on
datacenter addresses. Of the 224 ids ever inherited by the same-IP rule, 130 came from a
datacenter address and none of those had an account (91 on Amazon, 18 on Google: crawlers
inheriting each other); 5 came from a carrier address, none with an account; of the 89
from other addresses one had an account. So the rule removes links between strangers and
machines and has cost no observed catch.

What it opens: a visitor on a VPN who clears the browser gets a new guest on the same exit,
where the 12 h rule caught that before (changing the exit always avoided it). Bounded by
the guest caps ($2 a guest, $10 a day for all guests).

## The fingerprint read (2026-12-05)

`npx tsx --env-file=.env scripts/fingerprint-read.ts --own <email>`: read-only, prints
counts, never an email. Collection reached production on 2026-11-26, so this is 9 days:
242 browsers, 35 accounts, 16 new sign-ups with a fingerprint. Too small to fix thresholds;
read again in three to four weeks.

- The browser id did nearly all the work: four browsers hold 2, 2, 3 and 6 accounts, and
  every pair of accounts sharing a machine key also shared a browser id.
- PC machine key: the 6 keys with accounts have one account each. Five keys collide among
  browsers with no account and no common IP, all one shape (1920x1080, 8 cores, 8 GB, New
  York): automated, not players.
- Soft key: of 72 pairs of browsers sharing a small key (2 to 5 browsers), 67 had no IP in
  common. A matching soft key is mostly strangers.
- Unverifiable marks: 13 of 16 new accounts came on a fresh browser, which is normal. With
  that counted as a mark the two-mark rule catches 3 of 16.

Proposed from it, NOT decided by Alex yet:
1. The soft key is only a veto (a different OS or timezone cancels the IP sign); a
   matching soft key is not a sign, so "To build" 2 needs no record per key.
2. "No browser id and nothing to inherit" is not an unverifiable mark. Two of Brave,
   timezone mismatch and datacenter address.
3. The PC machine rule is recorded but not acted on for the first weeks.

## Known limits

- The network type is rough: a good VPN or a residential proxy looks like a home line, a
  datacenter address is often an honest person (iCloud Private Relay, a company VPN), and
  mixed operators are not typed. It tells when to distrust an IP; it does not catch anybody.

- Much of the audience is on Apple hardware, where the machine key is shared by many people;
  step 4 rests on an unmeasured key.
- Two iPhones of one model are identical; only the browser id and IP work there.
- The IP inheritance can link two real people in one home who both arrive without an id
  within 12 hours.
- This is fingerprinting. In the EU it falls under the same rule as cookies; fraud
  prevention is the usual ground, and the privacy policy should say what is collected. Not
  checked against the current policy.

## Answers (Alex, 2026-12-05)

- Question 1 (Discord $5 for linked accounts): postponed, done separately at the end.
- Question 2: an unverifiable account starts with $1, raised to the regular $3 once it
  becomes verifiable.
- Question 3: accounts from before credits get $2.
- Question 4: a NEW account that played as a guest first starts at $2, whatever the trial
  cost; nothing is taken off. (An account from before credits that takes a guest over still
  has the trial taken off: Alex spoke only of new accounts. Claude's reading, to confirm.)
- The daily cap stays when credits are switched on ("for now"): per account, $2 a day.
- The model bands stay as they are for unpaid accounts.
- Question 5 (a wrongly linked person): handled case by case, no rule.
- Question 6: the paid features are rewinds ("resets") and night replays. That is the
  whole list for now.
- While credits are off, the free daily cap is $2 (`freeDailySpendUSD: 2`, set the same day).

**Later the same day (Alex): credits are NOT being switched on.** Free accounts stay on the
refill, $2 a day and $10 a month (`freeMonthlySpendUSD: 10` set in the live config). The
second slice ships switched off; the check still runs and is stored.

## Open questions (Alex)

1. Do linked accounts each get their own Discord $5 (the claim is one per Discord user), or
   one for the group? Proposed: each, since it costs a Discord account.
2. The unverifiable start: $1, nothing until Discord, or the full $3 flagged? Proposed: $1.
3. Accounts from before credits: $3 like new ones, or more? Proposed: $3.
4. A guest who signs in has the trial spend taken off the start today; with $3 and a $2
   guest cap that can leave $1. Keep? Proposed: keep.
5. Does a wrongly linked person (the household case) get their own balance through Discord?
6. Which features exactly stay locked until payment, and does one payment unlock for good or
   only while the paid balance is above zero?
