# cibot

Discord counter-intelligence bot: canary links that show when a channel is being relayed, hunts that find the
relaying account, a join log. Plain Node 22, no packages, one process. README.md explains how each part works
and what was measured about Discord's link fetching. Where it runs and where its token comes from are in the
owner's private notes.

## Layout
- `cibot.mjs`: wiring (commands, probes, hunts, joins, presence). `src/hunt.mjs`: the halving logic, which knows
  nothing about Discord. `src/canary.mjs`: the HTTP server for canary addresses. `src/perms.mjs`: who can see a
  channel. `src/gate.mjs`: click-to-view marks. `src/ledger.mjs`: signs of life. `src/discord.mjs`: REST and
  gateway.

## Test safely
- `node --test` runs everything (no network). `.githooks/pre-push` runs it too (`SPHERE_CHECKS=off` skips it).
- A change to the hunt logic gets a simulated relay in `test/hunt.test.mjs` first.
- Live tests only in a server made for testing. `CIBOT_DEBUG=1` adds `POST /debug/ci` on loopback, which runs a
  subcommand without Discord's command UI; it is off unless set and must stay off in the running copy.

## Never
- Never run two copies on one token: both would answer the same command, and two hunts would fight over a
  channel's permissions.
- Never replace the application's whole command list (`PUT .../commands`): the bot may share its application
  with another bot. It adds and updates only `/ci`.
- Never answer Discord's fetch of a canary. An answered fetch is cached for half an hour and hides every repost.
- A hunt changes a channel's permissions. The original is saved before the first change and put back in a
  `finally`; keep it that way, and keep the restore at startup.
- The bot does not read message text. Do not add the Message Content intent.
- No token, canary secret or state file in the repo (`.env` and `data/` are ignored).
