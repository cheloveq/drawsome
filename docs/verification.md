# Gameplay verification

**2027-01-01 · 25/25 passed locally.** [Rules and setup](../README.md#game-modes).

**Release check:** The hosted version was subsequently checked for page and asset parity. The audio and party suites passed against the deployed Worker, including music signal detection, speech events, timer warnings, prompt moderation, hearts and PNG exports. This is separate from the local matrix below. Audio tests check browser events and signal, not perceived loudness or voice quality.

## Results

| Local target | API/game flow | Browser UI | Eight-player layout | Feature suites |
|---|---:|---:|---:|---|
| Node / SSE | 296 passed | 216 passed | 27 passed | Party, duo, modes and team passed |
| Wrangler local Worker / WebSocket | 297 passed | 216 passed | 27 passed | Party, duo, modes and team passed |

These are results from multiple runs. Targeted suites were rerun as assertions were added. The printed smoke totals exclude some direct assertions. Chrome drove the actual host and controller pages in separate browser contexts, including 360×640 and 390×844 phone viewports. No physical phone, independent QA or production acceptance is implied. Classic, portrait canvas controls, draft recovery, pause/reconnect, editable saved libraries, hearts, Last Chance and rematch were covered by the regression and feature runs. `git diff --check` passed.

## Checklist and evidence

Suite names refer to the scripts in [tests](../tests/). Each item applies to both local targets.

- [x] 1. **Gallery** (`smoke`): Six drawings across two rounds, each with a prompt, authored bluffs and two votes. The first image remained accessible and host and phone gallery data matched.
- [x] 2. **Individual highlights** (`party`): Host and phone downloaded PNGs. Signature and 960×1440 dimensions checked. Node: 47,764 bytes; Worker: 48,094 bytes.
- [x] 3. **Collage** (`party`): Three drawings exported together on host and phone. PNG signature and 1080×1620 dimensions checked. Node: 63,105 bytes; Worker: 64,871 bytes. Sizes describe these runs only.
- [x] 4. **Progressive reveals** (`duo`, `team`, `party`): Answers started at 0, 350 and 700 ms, truth last. Show all skipped pacing; reduced motion skipped staging. A real bluff vote identified the author and voter.
- [x] 5. **Blind collection** (`party`): The host displayed three saved prompts as a count. June edited privately on her phone; another player's suggestion stayed hidden from the shared screen and a non-moderator. Returning to shared review required confirmation.
- [x] 6. **Host prompt history** (`party`, `smoke`): The host stored three dealt entries in `drawsome.recent`. Separately, a new deal given `Old memory` as recent selected `Pink cloud` and `Secret peach` instead. This is preference, not a guarantee when the deck runs short.
- [x] 7. **Competitive duo** (`smoke`, `duo`): Maya scored 1,500 to Nico's 1,000 with a single winner. Both controllers and host reached standings automatically.
- [x] 8. **Drawn avatars** (`party`): A phone drew and saved a lobby avatar; the host showed the image on the lobby ticket and during drawing.
- [x] 9. **Live reactions** (`party`): A phone sent 😂 during a reveal and the host's live reaction area displayed it without advancing.
- [x] 10. **Best Artist** (`smoke`): Winning count was four correct guesses on submitted art.
- [x] 11. **Master Manipulator** (`smoke`): Winning bluff attracted one vote.
- [x] 12. **Most Gullible** (`smoke`): One vote cast for another player's bluff.
- [x] 13. **Funniest Bluff** (`smoke`, `party`): Zero in the no-heart game. In the party game June's “a duck number 0” received two hearts in the gallery.
- [x] 14. **Most Confusing Drawing** (`smoke`): Winning drawing had one incorrect guess.
- [x] 15. **Fan Favorite** (`party`): June won separately with three hearts on host and all phones. Choices could be changed and survived reload. The same game showed the two-heart bluff award.
- [x] 16. **Personalized commentary** (`party`): Kai selected June's bluff on Rosa's drawing. The host displayed “June fooled Kai!” and reported correct guesses on other turns.
- [x] 17. **Leaderboard overtakes** (`duo`, `team`): Kai passed June. Both rows moved in normal motion; the reduced-motion run showed the same order without animated movement.
- [x] 18. **Speed Draw** (`modes`): The browser observed the shortened 25-second drawing and 10-second voting countdowns.
- [x] 19. **One Line** (`modes`): The first stroke changed the canvas; a second attempt elsewhere left the image unchanged.
- [x] 20. **Double Trouble** (`modes`): The controller showed a combined prompt separated by ` + ` and both players submitted drawings.
- [x] 21. **Inside Jokes** (`modes`): With only `secret apple` and `secret carrot` contributed, both phones received group prompts.
- [x] 22. **Telephone** (`team`): Second-pass drawing prompts contained first-pass interpretations. Host and both phones showed a labeled chain and four gallery entries.
- [x] 23. **Blind Artist** (`modes`): After 1.4 seconds the phone canvas matched the blank image. The decoded submitted drawing still contained ink at the center pixel.
- [x] 24. **Endless** (`team`): Play continued into round two despite a one-round setting. The host finished from standings, producing four gallery entries.
- [x] 25. **Co-op** (`team`): The host and both phones displayed the shared “Goal reached” result after a successful round.

## Repeat locally

Use the installed dependencies and Google Chrome. Start `PORT=3075 npm start` and `npm run dev:worker` in separate terminals. From the repository root, run the following in a third terminal. These tests create disposable local rooms; do not point them at production.

```bash
set -e
unset BASE_URL MANUAL MOTION
npm test
npm run test:ui
npm run test:full
export BASE_URL=http://127.0.0.1:8787
npm test
npm run test:ui
npm run test:full
for target in http://localhost:3075 http://127.0.0.1:8787; do
  export BASE_URL="$target"
  node tests/party.mjs
  MANUAL=1 node tests/duo.mjs
  MOTION=reduce node tests/duo.mjs
  node tests/modes.mjs
  node tests/team.mjs
done
```
