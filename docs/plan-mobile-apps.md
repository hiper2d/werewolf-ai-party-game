# Mobile apps (iOS and Android): options and plan

Status: **parked** (2026-12-13, Alex). Order decided: first polish the web version and finish
the current work (multiplayer), then mobile. Nothing here is built.

Route chosen 2026-12-24 (Alex): stay on Next.js and wrap the bundled screens with Capacitor;
React Native only if Apple rejects the app as a wrapped website or the web view feels wrong
on a real phone. The store-approval risk was discussed that day: it is about a shell that
loads a URL and about payments, account deletion and sign-in, not about Capacitor itself
(from memory, still "check").

This is the record of a discussion on 2026-12-11/13, not a finished design. Store rules and
prices are from memory and were NOT checked against the current guidelines: verify every
item marked "check" before acting on it.

## Goal

- Werewolf in the App Store and on Google Play, next to the web version. **Store presence is
  the whole point**, so an installable website (PWA) alone is not enough.
- One user base and one set of games across web, iOS and Android.
- Shared code, released once where possible.

## What we have (measured 2026-12-12)

| Part | Lines | For an app |
|---|---|---|
| Server: game logic, billing, AI calls (`app/api`) | ~17,600 | Stays; needs a way for an app to call it |
| Prompts and model policy (`app/ai`) | ~4,600 | Stays (server only) |
| Shared rules: views, bill, presence, hints (`app/utils`) | ~7,000 | Reusable from any TypeScript client |
| Screens and components (`.tsx`) | ~17,400 | Reused or rewritten, depending on the route |

- 87 server actions in 22 `'use server'` files. Only a Next.js page can call them: there is
  no public HTTP API.
- 63 files run in the browser; 26 of them call server actions directly.
- 14 of the 15 pages are built on the server first (they read the session and the game
  there). Four routes carry an id in the address (`/games/[id]`, `/games/preview/[id]` and
  their join pages).
- Sign-in is NextAuth with browser cookies (Google, GitHub, the guest provider).

Already true and needing no work: accounts, games, billing and every rule live in Firestore
and the server code, so any client that signs into this backend shares users and games. The
backend is already centralized. Live updates are Firestore listeners per seat, which exist
for web and native alike.

## Routes considered

| | PWA | Capacitor, loading the live site | Capacitor, bundled | React Native (Expo) | Native Swift + Kotlin |
|---|---|---|---|---|---|
| In both stores | Google Play only | Yes | Yes | Yes | Yes |
| Our screens | Reused | Reused | Reused | Rewritten once | Rewritten twice |
| Release once | Yes | Yes | Server yes; screens by store release or over-the-air update | No | No |
| New server work | None | Little | HTTP API + token sign-in | HTTP API + token sign-in | HTTP API + token sign-in |
| Feel | Web page | Web page | Web page | Native | Best |
| Verdict | Rejected: no iOS store presence | Rejected (below) | **Recommended** | Fallback | Rejected: three codebases for one developer |

**Capacitor** is an open-source tool (Ionic team, since 2019) that wraps a web app in a real
native project for iOS and Android: one web view, plus plugins for push notifications,
native sign-in, deep links, haptics.

**Why not the shell that loads the live site.** Capacitor's standard mode bundles a static
copy of the web app. Ours cannot be bundled as it is, because pages are rendered on the
server and call server actions. The mode that loads a remote URL works, but Capacitor
documents it as meant for development (check), it is the setup Apple is most likely to
reject as a wrapped website, and Alex's judgement is that it would be shady for an app.

**Why Capacitor bundled over React Native.** Once the API exists the choice is feel against
maintenance. One set of screens fits a single developer, and a chat-and-cards game does not
need native rendering. If the web view feel disappoints on a real phone, React Native can
replace the shell against the same API.

**React Native** (for the record): still one of the two leading cross-platform choices with
Flutter; Expo handles builds, submission and over-the-air JavaScript updates. Reuses the
server, the shared rules and our React knowledge; costs a second set of screens and every
UI feature built twice from then on.

## The split this needs

The server stays where it is. The screens must stop depending on being rendered by it.
Three ways were compared:

- **A. One project, two builds.** Export an app build from the same Next.js app. Smallest on
  paper, but Next.js cannot statically export pages with an id in the address, so the app
  build needs workarounds.
- **B. Shared screens package (recommended).** Screens move to a shared package; the website
  and a small app project both use it. The website's pages become thin wrappers and keep
  their server-built first load, so nothing changes for current players.
- **C. Separate backend service.** The backend leaves Next.js for its own server, one client
  app for all three platforms. Largest; touches billing and game code that works today.
  Interesting only together with the table worker (below).

What B consists of:

1. **One HTTP endpoint in front of the server actions.** They are ordinary async functions,
   so an endpoint that dispatches to an allowlist covers most of it. Game logic untouched.
2. **Token sign-in.** A second way to resolve the session beside the cookie.
3. **A client layer for the 26 calling files.** On the web it uses the server actions as
   now; in the app it uses the API.
4. **First load by fetch.** The 14 server-built pages get a path that fetches their data
   through the API after loading.
5. **The app project.** Bundles the same screens with Capacitor.

Steps 1 and 2 do not affect the website and everything else depends on them: they are the
first concrete work when this is picked up.

## What store presence adds (all "check")

- **Developer accounts.** Apple $99 a year, Google $25 once. Google makes new personal
  accounts run a closed test (about 12 testers, 14 days) before going public.
- **Account deletion.** Apple requires in-app deletion of an account created in the app. We
  have none: removal is by hand on request.
- **Sign-in.** Google refuses OAuth inside an embedded web view, so native Google sign-in or
  a hand-off to the system browser. "Sign in with Apple" is required next to other social
  logins. Guest play helps: Apple dislikes a forced login before anything is shown.
- **Payments on iOS.** Buying balance in the app falls under Apple's in-app purchase (15 to
  30% cut). Simplest start: no purchase in the iOS app, top-ups on the website only, and in
  most regions the app may not link to them.
- **Content rules.** AI-written text and player chat in shared games: both stores expect a
  way to report content and block a player, and an honest age rating. The content screen and
  hide-after-refusal cover part of it.
- **Privacy labels.** The device check on `/privacy` must be declared; the page, the labels
  and the code must agree (Alex said in public that the page matches production).
- **Join links.** An invite must open the app, not the website: universal links on iOS, app
  links on Android.

## Multiplayer on phones

The rules are the same on every route, but multiplayer leans on a screen that stays open,
and this is already true for anybody playing in a phone browser today.

- **The host's screen runs the table.** Bots speak, vote and act only while the host's page
  is open and asking. A locked phone or another app in front stops the game for everybody.
- **Presence.** A backgrounded app reads as away. After two minutes the others see "Take
  over as host", and a paying player pauses the game (`PAYER_AWAY_AFTER_MS`).
- **The goodbye signal** on page close is unreliable in mobile browsers, so the 150 s
  staleness rule does the work more often.
- **Turn alerts** are a chime and a flashing tab title: nothing on a locked phone. Push
  notifications replace them (in a PWA on iOS only after "Add to Home Screen").

**The real fix is a table worker:** a process that advances shared games by itself instead
of the host's browser. It was ruled out in `plan-multiplayer.md` (decision 1, no relay
through Vercel) because of the Hobby CPU cap, so it means a small always-on server beside
Vercel. A turn is almost all waiting on a model provider, so one small instance (Lightsail,
Fly.io or Railway, about $5 to 10 a month, check) is far more than our volume needs.
Server-sent events are NOT needed for it: the Firestore listeners already push to every
screen. The site stays on Vercel. Cheaper patch without it: longer away timers for phone
players plus push notifications; a host who leaves still stops the game.

Check also: Vercel's Hobby plan is, as far as remembered, for non-commercial use, and the
game takes Stripe payments, so Pro (about $20 a seat a month) may be required regardless.

## Order, when this is picked up

1. Phone layout polish on the website and make it installable. Most of the work, needed
   anyway, and carried into the app.
2. The HTTP endpoint and token sign-in.
3. The client layer and the shared screens package.
4. The Capacitor app: native sign-in, push notifications, account deletion, join links.
5. Android first (lighter review, shows what breaks), then iOS.
6. The table worker, before multiplayer is promoted on phones.

## Open questions

- Is the web view feel good enough on a real phone? Decides Capacitor against React Native;
  answer it with the Android build.
- Over-the-air updates of the bundled screens: which service, and what Apple currently
  allows.
- Payments: no purchase in the iOS app, or in-app purchase with its cut.
- Whether to do option C together with the table worker instead of B.
