# Phone apps (decided 2026-11-17)

## The decision

**hubnx Agent for iPhone and Android: a companion to the person's own computer, released right after v1, as v1.1.**
It pairs by a QR code the computer shows, works anywhere, is end-to-end encrypted, and the computer stays the one home of
the person's data.

## Why

| Evidence | Source |
|---|---|
| Telegram, v1's only phone channel, is used regularly by about 9% of US adults, 10% in the UK, 11% in France and 16% in Germany (32% in Spain, 29% in Italy). Its BotFather setup is where people who aren't engineers give up | Statista and Levada via demandsage.com, year not stated (*unverified*) |
| People ask for phone apps and can't get them: Hermes's Android beta is full ("The public Android beta join link is full", 17 comments); "no app for Android" (Lindy, 5★) | hermes-agent#147269, 2026-10-31; Trustpilot, 2026-11-11 |
| Muse, the agent non-engineers use most, is phone-first: 10M+ accounts | Zuckerberg, Meta's Q3 call ([AP via KSAT](https://www.ksat.com/business/2026/10/21/meta-q3-revenue-tops-estimates-and-zuckerberg-says-muse-accounts-have-topped-10-million/), 2026-10-21) |
| The rivals closest to us leave it open: Nod has no phone app (Telegram and WhatsApp only); Hermes has none in the stores; OpenClaw's apps reach the computer only on the same Wi-Fi or through Tailscale ("Tailscale Serve is the recommended remote path") | [Nod's docs](https://nod.n8n.io/docs/) (read 2026-11-14); OpenClaw `docs/platforms/ios.md` at the pinned commit |
| The stores approve companions: OpenClaw's apps are in both. Apple's rule 5.1.2(i) asks for consent before personal data goes to a third-party AI | OpenClaw's [iOS](https://docs.openclaw.ai/platforms/ios) and [Android](https://docs.openclaw.ai/platforms/android) docs; [TechCrunch](https://techcrunch.com/2025/11/13/apples-new-app-review-guidelines-clamp-down-on-apps-sharing-personal-data-with-third-party-ai), 2025-11-13 |

## What the phone app does

- **The conversation**: the same one thread as the window and Telegram; voice input; "Send to hubnx Agent" from any app's
  share sheet.
- **Cards in full**, answered on the phone (a full card, so a yes is allowed, as on Telegram); receipts; the log;
  schedules; the Memory screen, to read and edit.
- **A notification when a card waits**: "hubnx Agent needs your yes", with no content in the push itself; the card is
  fetched over the encrypted link.
- **Reminders copied to the phone's own notifications**, so they ring even while the computer sleeps.
- **Honest about the computer**: "Your computer is asleep · hubnx Agent gets this when it wakes".

## "Sync": one home, not two copies

- The computer keeps everything: memory, the log, schedules, keys. The phone is a window and a remote: a live view, plus
  an encrypted copy of recent messages to read offline.
- A message sent while the computer is asleep waits, encrypted, and runs when it wakes. Nothing is merged from two
  copies, so there are no conflicts and nothing to lose.
- Keys never go to the phone; only the computer calls the AI.

## How it connects

- **Pairing**: the computer shows a QR code; the phone scans it; the two exchange keys that never leave them
  (end-to-end encryption).
- **On the same Wi-Fi**: directly.
- **Anywhere else**: through a small relay of ours that passes only encrypted bytes and holds them briefly while a device
  is offline. Open source like the rest; others may run their own later.
- **Notifications**: Apple's and Google's push services take pushes only from a sender holding our credentials, so the
  relay sends the contentless wake-up.
- **The promise stays true**: no middleman can read anything; the relay sees encrypted bytes, never messages.

## How it's built

- One codebase for both phones, reusing the window's screens (plain TypeScript) inside a native shell (Capacitor, MIT),
  with native notifications, the QR scanner, voice and the share sheet. Two separate native codebases would mean every
  screen twice.
- The window's protocol, carried over the encrypted link. v1 keeps that protocol free of anything tied to Electron:
  every request, answer and event is plain data, proven by `app/src/shared/protocol.test.ts` (each comes through
  JSON unchanged, and a new message without a sample fails to compile). The Electron-only asks (open a link,
  notification preferences, the clock style) go to the main process through separate bridge calls, never the core.
- Three changes in v1.1, none in v1 (2026-11-17):
  - **Several viewers at once**: the core serves one window at a time today (a new port replaces the old); the
    phone beside the computer's window needs the app channel to send each event to every viewer.
  - **Computer-only requests refused from a phone**: choosing the AI with a key and downloading a model, so a key
    never travels from the phone either.
  - **The link authenticates the paired phone**: today the port itself counts as the person.

## When

After v1's launch, as v1.1. v1 keeps Telegram, and none of its steps wait for this.

## Costs

Kept private.

## Not now

- A phone-only agent with no computer: iOS lets no app run an agent on a schedule in the background, and Android stops
  background apps.
- Copying memory or keys to the phone.
- WhatsApp: only an official route, the EU first.
