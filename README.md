# Wordle Together

Co-op Wordle for two: a shared board where **either player can type and guess**, optional **peer-to-peer voice chat**, **private rooms with codes/invite links**, **random matchmaking**, a **daily challenge with leaderboards**, **quick reactions**, **accounts**, and protections against people who join random games to ruin them. Built with Next.js (App Router) for Vercel.

## Deploy on Vercel

1. Push this folder to a GitHub repo and import it in Vercel (framework: Next.js, no build settings to change).
2. In the Vercel project open **Storage → Marketplace → Upstash Redis**, create a database and connect it. This sets `KV_REST_API_URL` / `KV_REST_API_TOKEN` automatically (`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` also work).
3. In **Settings → Environment Variables** add **`AUTH_SECRET`**: any long random string (for example the output of `openssl rand -base64 32`). Sign-in cookies are signed with it. Without it, accounts return a clear error on Vercel.
4. Optional: `IP_SALT` and `DAILY_SALT` (any random strings; the second keeps tomorrow's daily word unpredictable), and the TURN settings below.
5. Deploy. Voice chat needs HTTPS, which Vercel provides.

Without Redis the app works locally only (in-memory storage). On Vercel it shows a "storage isn't set up" message instead of silently misbehaving, because serverless instances don't share memory.

| Variable | Purpose | Default |
| --- | --- | --- |
| `AUTH_SECRET` | Signs session cookies. **Required on Vercel.** | none |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (set by the integration) | none |
| `REQUIRE_LOGIN_FOR_MATCH` | Set to `off` to let guests use quick match | on |
| `DICT_API` | Set to `off` to use only the bundled word list | on |
| `IP_SALT`, `DAILY_SALT` | Salts for IP hashing / the daily word | built-in |
| `NEXT_PUBLIC_TURN_URL`, `_USERNAME`, `_CREDENTIAL` | TURN relay for voice on strict networks | none |

## Run locally

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # 29 tests: rules, rooms, matchmaking, accounts, daily, anti-troll (Node 22+)
npm run typecheck
```

To try two players on one computer, use two browser profiles (or one normal and one incognito window): each browser is a separate "device". Random matchmaking never pairs a device with itself.

## Features

- **Solo play:** endless words, or today's daily word on your own. The answer stays on the server until the round ends. Solo daily results are ranked for signed-in players.
- **Race mode:** two players get the same word on separate boards with a shared clock (3, 5 or 10 minutes in a private room, 5 in quick match) and a 3-2-1 start. Each player sees the other's board only as blurred progress (rows used and letters typed, never letters or colours, since colours would leak the word). When both finish, or time runs out, both boards are revealed side by side. Fewest guesses wins; with equal guesses the faster finish wins; if only one solves it, that player wins. No voice chat. Works in private rooms (invite link carries `&race=1`) and in quick match (choose Race).
- **Time attack:** solo, 1, 2, 3 or 5 minutes per word, a fresh clock for each new word.
- **Shared board:** either player can type, delete and submit. Each letter is written in its author's ink (blue or magenta). The board is **locked until the second player joins** (enforced on the server, not just in the UI), and locks again if the partner leaves.
- **Navigation:** separate pages for Play, Solo, With a friend, Quick match, Daily, Leaderboard, How to play and Account, addressed by hash (`#/solo`, `#/daily`, ...) so Back, Forward and refresh work. Leaving a game with Home keeps it open and shows a "Back to game" link.
- **Voice chat:** WebRTC audio, peer-to-peer. The server only relays tiny offer/answer/ICE messages. It starts only when *both* players click Voice, and each can mute their mic or their partner.
- **Rooms:** private rooms with a 5-character code or an invite link (`/?room=ABCDE`).
- **Quick match:** random pairing with hard mode and fair guess shares (see protections). Requires a free account.
- **Daily challenge:** one shared word per UTC day. Everyone's room has the same word. A room is **ranked** when every player is signed in and it's each player's **first** attempt at today's word, since replaying a word you already know wouldn't be fair. Ranked results appear on today's leaderboard (fewest guesses, then fastest). Wins and daily streaks feed the all-time board.
- **Quick reactions:** preset emoji and phrases only (no free text to abuse), rate limited, and each player can hide partner reactions in Settings.
- **Accounts:** username and password (scrypt-hashed), signed httpOnly session cookie, no email needed. Accounts keep daily streaks and give bans something to stick to.
- **Dictionary:** about 6,500 bundled words are accepted as guesses. Any other 5-letter word is checked against the free dictionaryapi.dev service and cached, so the accepted set is effectively unlimited. Solutions come from about 1,600 common words (`lib/words-data.ts`), never repeat within a room, and rounds are endless.

## Real-time updates

The browser opens a streaming connection (`/api/stream`, Server-Sent Events format read with `fetch`). The server watches the room every ~400 ms and pushes a message the moment something changes, so a partner's typing shows up in well under a second (about 100 ms in local tests). Streams last about 50 seconds (serverless time limit) and the client reconnects automatically. If streaming fails or a proxy buffers it, the client falls back to plain polling of `/api/state` without any visible change.

This is "push" from the browser's point of view, but the server still checks Redis a few times per second per player, so a busy site will outgrow Upstash's free tier. A managed pub/sub service such as Ably or Pusher would remove that polling; it isn't included because it needs an external account and key.

## Protections against people ruining random games

| Problem | What stops it |
| --- | --- |
| Burning guesses on junk | Guesses must be real words, and hard mode is forced (revealed hints must be reused) |
| One player taking every guess | Each player gets 3 of the 6 guesses per round while their partner is active. If the partner is idle for 60s, the cap lifts |
| Spamming submits | 2s cooldown between submits, plus server rate limits per device and per network |
| Filling or wiping the shared row | Every letter shows who typed it. You can't erase a letter your partner typed in the last 4 seconds, but a stuck row can still be cleared afterwards |
| Staying in a room just to be annoying | Report and Leave are one click. A report ends the room and permanently blocks that pair, even if one of them switches browser or account |
| Repeat offenders | 3 different reporters within 7 days lead to a matchmaking ban of 1, then 3, then 7 days. **The ban applies to both the account and the browser**, so creating a new account on the same browser, or signing in from a new browser, doesn't escape it. Players with strikes go into a "probation" pool and are only matched with each other |
| Throwaway accounts | Quick match needs an account; sign-ups are limited to 5 per network per day; logins are rate limited |
| Report abuse | One vote per person, a daily cap on reports, and reports from a room younger than 30s or from the same network don't count toward bans |
| Abusive voice | Voice is opt-in per player and per match, with one-click mute of the partner. There is no free-text chat to abuse |
| Offensive names | Names and usernames are filtered; accounts always play under their username |

Limits: a determined person can still evade a ban by changing browser *and* network *and* creating a new account. Reported players are never told who reported them. For stronger identity, add email or social sign-in on top of `lib/accounts.ts`.

## Project layout

```
app/api/[action]/route.ts   JSON API (accounts, rooms, matchmaking, leaderboard, fallback polling)
app/api/stream/route.ts     streaming updates
lib/game.ts                 scoring + hard-mode rules (pure)
lib/rooms.ts                room state and all co-op rules
lib/matchmaking.ts          random queue
lib/safety.ts               rate limits, reports, bans, probation
lib/accounts.ts             accounts + session cookie
lib/daily.ts                daily word, stats, leaderboards
lib/dictionary.ts, words*.ts  word lists + online fallback
lib/voice.ts                WebRTC client
app/page.tsx                view router and app state
lib/nav.ts                  hash routing hook
components/                 Pages (home, solo, friends, daily, account...), Match, TopBar, Game, Board, Keyboard, Rules, AuthModal, Leaderboard, Modal, Icons
tests/                      node:test suites
```
