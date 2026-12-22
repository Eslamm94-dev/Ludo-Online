# 🎲 Ludo Party

A colourful online multiplayer Ludo game. The website is plain HTML, CSS and JavaScript (no build step) and runs on GitHub Pages. Rooms, dice, rules, chat and reactions run on a free [Supabase](https://supabase.com) project.

## Online play: nothing to set up

Out of the box, players connect browser to browser with [PeerJS](https://peerjs.com), like a peer-to-peer chess game. Create a room, share the code or invite link, and play.

- The **room creator's browser is the referee**: it rolls the dice and checks moves. Keep that page open and in front. If the creator leaves, the game ends; if their phone sleeps, it pauses.
- A creator who modifies their own browser could cheat. Fine among friends.
- PeerJS's free public server introduces the browsers. Some strict mobile or office networks block direct connections; try another network.

## 1. Optional: Supabase for a real server referee

Do this only if you want dice and rules enforced by a server. Filling in `js/config.js` switches the game to Supabase automatically.

1. Sign up at supabase.com and create a **New project** (Free plan). Pick a region close to your players.
2. Open **SQL Editor → New query**, paste all of `supabase/schema.sql`, and press **Run**. It creates the tables, rules, security policies and Realtime settings. It is safe to run again.
3. Open **Authentication → Sign In / Providers** and turn on **Allow anonymous sign-ins**. (Players get an identity without email or password.) Leave CAPTCHA protection off: the game does not send CAPTCHA tokens.
4. Copy the **Project URL** and the **publishable** key (`sb_publishable_…`, or the legacy `anon` key) from **Project Settings → API Keys** (the URL is also under **Connect**).
5. Paste both into `js/config.js`.

The publishable key is meant to be public. **Never** put the `secret` / `service_role` key in this project.

## 2. Publish on GitHub Pages

1. Create a GitHub repository (public, if you are on the free GitHub plan).
2. Upload the *contents* of this folder, so `index.html` is at the top level. With git:
   ```bash
   git init && git add . && git commit -m "Ludo Party"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/ludo.git
   git push -u origin main
   ```
3. In the repository: **Settings → Pages → Build and deployment → Deploy from a branch**, choose `main` and `/ (root)`, then **Save**.
4. After a minute or two the game is at `https://YOUR-NAME.github.io/ludo/`.

## 3. Test multiplayer

- **Two devices:** open the page on each. One taps *Create Room*, the other *Join Room* and types the code (or opens the *Invite* link).
- **One computer:** open extra tabs as `…/ludo/?player=2`, `?player=3`, `?player=4`. Each value is a separate player. (Two tabs with the same value are the same player.) Private windows and different browsers work too.
- **Reconnection:** reload a tab mid-game, or turn Wi-Fi off and on. You return to your seat.
- **Random match:** tap *Play Online* in two tabs and choose the same player count.

Before inviting friends, run through this once on your live site: create and join, roll and move, chat, send a reaction, hear sounds, reload one tab.

To try the site on your computer before publishing, serve the folder (opening `index.html` directly will not work): `python3 -m http.server 8000`, then visit `http://localhost:8000`.

## How to play

| Rule | In this game |
|---|---|
| Leaving the yard | Needs a 6 |
| Rolling a 6 | Roll again |
| Three 6s in a row | Third one is forfeited, turn passes |
| Capture | Land on an opponent outside a safe square; all their tokens there go home |
| Safe squares | The four coloured start squares and four star squares |
| Home | Needs the exact number |
| Stacks | Tokens can share a square; there are no blockades |
| Extra turns | Only from a 6 (not from capturing or reaching home) |
| Winning | First to bring all four home wins; play continues to rank the rest |
| Slow or offline player | Auto-played after 30 s (8 s once disconnected) |

Controls: tap the die (or press Space); tap a glowing token (or press 1–4). A move with only one option plays itself.

To change a rule, edit **both** `js/rules.js` (local play) and `supabase/schema.sql` (online), run the SQL again, then run the parity test.

## Project layout

```
index.html           screens
css/style.css        look, animations, responsive layouts
js/config.js         your Supabase URL and key
js/main.js           screens and input
js/net.js            picks the online mode; local session
js/peer.js           serverless online play (PeerJS), host is referee
js/rules.js          game rules (no UI, no network)
js/board.js          SVG board and token animation
js/fx.js             confetti, giant emoji reactions, banners
js/audio.js          music and sound effects
supabase/schema.sql  server: tables, rules, security
vendor/              supabase-js and PeerJS (MIT), bundled so no CDN is needed
tests/               automated tests
```

## How it stays fair and in sync

- Browsers cannot write to any table. They call database functions that lock the room, check the caller and the turn, and apply the rules. The die is rolled inside the database.
- Every action carries the move number the player saw, so double taps and replays are ignored.
- Realtime only signals "something changed"; each client then fetches the full room with `sync_room`. A 2.5 s heartbeat covers missed signals and reconnects.
- Spam limits on chat and reactions are enforced on the server. Names and messages are shown as plain text.

## Audio

Music and all effects are generated in the browser by `js/audio.js`, so there are no audio files and nothing to license. Sound starts after the first tap or key press, as browsers require. Music and effects have separate volume sliders, plus a mute button.

## Free-plan limits and troubleshooting

- Supabase **pauses a free project after about a week of low activity**. Press *Resume project* in the dashboard.
- Anyone with your site can create anonymous users and rooms. Rooms are deleted after 24 h; you can clear old anonymous users under **Authentication → Users**. This suits games with friends, not a large public launch.
- *"Sign-in failed"*: anonymous sign-ins are off (step 1.3).
- *"Could not find the function…"*: run `schema.sql` again.
- *"Online play is not set up yet"*: `js/config.js` is empty, or your browser cached the old copy (hard-refresh).
- Board updates only every few seconds: check that `rooms` is in the `supabase_realtime` publication (**Database → Publications**).

## Automated tests

Needs Node 20+, a local PostgreSQL (14+) and `psql`. Nothing here touches your Supabase project.

```bash
cd tests
npm install && npx playwright install chromium
DB=postgres://postgres@localhost:5432/postgres npm run setup
npm run parity   # JavaScript rules vs SQL rules over 25 full games
npm run e2e      # several real browsers against the real SQL
npm i --no-save peer && node peer-e2e.mjs   # serverless online mode (no database needed)
```

The end-to-end test uses a **local stand-in** for Supabase's sign-in, HTTP API and Realtime (`tests/devserver.mjs`). It runs the real `schema.sql` with real permissions, but it is not Supabase itself, so do the live check in step 3 after deploying.
