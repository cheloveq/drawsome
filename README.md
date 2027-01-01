# Drawsome

**Bad art. Good lies.** A drawing and bluffing game for 2–8 players. Put the room on a shared screen and use a phone each. No accounts, app installs or sign-up codes.

[**Host a game**](https://drawsome.chlvq.com/host) · [**Join on your phone**](https://drawsome.chlvq.com/play) · [Game modes](#game-modes) · [Run locally](#run-locally) · [Testing](#testing)

![Two players share the crown in a three-player game](docs/screenshots/host-10-final.png)

## Your first round

<img src="docs/screenshots/player-02-draw.png" align="right" width="180" alt="Phone drawing tools below a portrait canvas">

1. Open **Host a game** on a laptop or TV. Scan the QR code on each phone. Pick **Classic** and one round for a quick introduction.
2. Draw your secret prompt. Three shades of blue, an eraser and undo are all you need.
3. When someone else's drawing appears, write a plausible title. The best bluff sounds just believable enough to be real.
4. Vote for the original prompt. Watch the bluffs fall away, see who fooled whom and give a heart to your favorite drawing or joke.
5. Save a drawing or a collage from **Gallery & awards** before starting a rematch. The gallery resets when you play again.

**Scoring:** Guess correctly for 1,000 points. The artist earns 1,000 per correct guess on a submitted drawing (500 in a two-player game). Each vote for a bluff earns its author 500. Last Chance doubles the points. Hearts decide Fan Favorite separately.

<br clear="right">

## Game modes

| Mode | The twist |
| --- | --- |
| Classic | Draw, bluff, vote. Pick one to three rounds and an optional double-points finale. |
| Speed Draw | 25 seconds to draw, 15 to bluff, 10 to vote. |
| One Line | One continuous stroke. Undo to try again. |
| Double Trouble | Make two prompts work in one drawing. |
| Inside Jokes | Only your group's prompts become drawings. Add enough for every player and round, including Last Chance. Voting can still include house decoys. |
| Telephone | Draw a caption, caption a drawing, then compare the chains. No voting or points. |
| Blind Artist | Ink disappears when you lift your finger. The whole drawing comes back at the reveal. |
| Endless | At each standings screen the host can keep going or finish. |
| Co-op | Pool your points against a shared goal instead of competing. |

### Make it yours

- **Word library:** collect up to 200 prompts of 48 characters each. Select a moderator's phone before inviting suggestions to keep the entries off the shared screen. The host browser still receives the list and can save, edit or reuse it. The clean filter covers built-in prompts only.
- **Host audio:** open **Audio** to set master, music, voice and effects levels. Play the rules in the lobby or enable automatic introductions. Phase calls, spoken time warnings, music and effects switch independently. Music softens under speech. Shuffle the bundled narrators or lock a favorite. Rob, the wannabe robot, uses browser speech where available. Only scripted lines and public numbers are spoken.
- **Lobby and timers:** the first player can help configure and start the game. Normal gives 3 minutes to draw, 60 seconds to bluff and 45 seconds to vote. The reveal shows the truth last. Turns can close early when everyone submits.
- **On your phone:** pinch to zoom the canvas, edit a submission while its turn is open, and pick a Fan Favorite after voting. Resubmit edits before the turn closes or the original entry counts.
- **Party controls:** pause the clock, reconnect after a refresh, sketch an avatar, react during reveals or skip the reveal animation. Reduced motion is respected.

<details>
<summary>See the host audio mixer</summary>

![Host volume sliders and narration switches](docs/screenshots/drawsome-host-mixer.png)

</details>

## Run locally

Use Node.js 24 LTS. The game server needs no package installation or build step.

```sh
git clone https://github.com/cheloveq/drawsome.git
cd drawsome
npm start
```

Open [localhost:3000/host](http://localhost:3000/host). Put phones on the same trusted Wi-Fi and use the QR code or the computer's LAN address followed by `/play`. `localhost` on a phone points to the phone itself. If a guest network isolates devices, use the hosted game instead. **Do not expose port 3000 to the internet.**

### Cloudflare Workers

```sh
npm ci
npm run dev:worker
```

Open [127.0.0.1:8787/host](http://127.0.0.1:8787/host). This runs locally. To publish your own instance, choose an unused Worker name in `wrangler.jsonc`, authenticate with `npx wrangler login`, review your account and usage limits, then run `npm run deploy:worker -- --dry-run` before `npm run deploy:worker`. The example targets your own workers.dev hostname, not the hosted game's domain. Never commit credentials.

## How it works

| Component | Responsibility |
| --- | --- |
| `public/` | Plain HTML, CSS and JavaScript for the host and controllers. No bundler. |
| `server.js` | In-memory Node server with server-sent events for local games. |
| `worker.js` | Cloudflare Worker with a SQLite-backed Durable Object per room and live WebSockets. |
| `party.cjs`, `pause.cjs` | Shared mode, library, gallery, award and pause logic. |
| `data/prompts.json` | 268 original prompts. Keep the existing entry shape when adding more. |

**Privacy:** Room codes are invitations, not access controls. Use fictional names and avoid sensitive drawings or prompts. Browsers retain room credentials and saved lists. Never share raw network traces, tokens or private URLs. Node loses rooms on restart. Worker snapshots can persist beyond the game; a rematch is not a storage deletion guarantee.

## Testing

```sh
npm ci
npm test                    # starts its own Node server
npm run test:ui             # Chrome: host and controllers
npm run test:full           # eight-player layouts
```

With a local server running, use the same browser suites against either transport. Set `BASE_URL` to `http://127.0.0.1:8787` for Wrangler. These tests create real rooms. Use local targets, not the public game.

```sh
export BASE_URL=http://localhost:3000
for suite in duo party modes team audio; do node "tests/$suite.mjs" || exit 1; done
```

The audio suite requires functioning English speech synthesis. See [feature verification](docs/verification.md) for the acceptance checklist.

## Contributing and credits

For a bug report, include the mode, player count, browser, transport and steps to reproduce. Remove room codes and private details. For gameplay changes, cover both transports and check the phone and host views. Please discuss large changes before opening a pull request.

Drawsome is an independent game with original art, prompts, code and music. It is not affiliated with Jackbox Games. Bundled dependencies retain their own licenses: [qrcode-generator](public/vendor/qrcode-generator.LICENSE.txt) (MIT) and [Bricolage Grotesque, DM Sans and Caveat](public/fonts/licenses/) (SIL OFL). No separate license is granted here for the original game.
