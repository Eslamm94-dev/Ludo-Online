# 🎲 Ludo Party

A colourful online multiplayer Ludo game. The website is plain HTML, CSS and JavaScript (no build step) and runs on GitHub Pages. Rooms, dice, rules, chat and reactions run on a free [Supabase](https://supabase.com) project.

## Online play: nothing to set up

Phones talk through free public MQTT relays (EMQX and HiveMQ, both at once), so it works on Wi-Fi and mobile data with no account. Messages are encrypted with a key made from the room name or code; use an unusual friend-room name. These relays are free test services with no uptime guarantee.

- **Friend room:** both type the same private name (or one opens the other's link). Whoever arrives first waits; the game starts when the second arrives. Anyone who knows the name can use it, so pick something unusual.
- **Create Room:** 2–4 players with a code or link. A link asks for name and icon first.
- The **room creator's phone is the referee**. Keeping your seat (← then *Keep Seat*, or the Back button) is fine; while the creator is in another app the game may pause. If the creator chooses *Leave*, or closes the page for long, the room stops.

The `supabase/` folder and `js/config.js` are from an earlier version and are not used now.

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
- **Friend room:** open `…/?friend=test123` and `…/?friend=test123&player=2`.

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

## Audio

Music and all effects are generated in the browser by `js/audio.js`, so there are no audio files and nothing to license. Sound starts after the first tap or key press, as browsers require. Music and effects have separate volume sliders, plus a mute button.

## Automated test

```bash
cd tests && npm i --no-save aedes@0.51 ws websocket-stream playwright && npx playwright install chromium && node peer-e2e.mjs
```
