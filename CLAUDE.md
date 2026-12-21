# cibot

Discord counter-intelligence bot: canary links that show when a channel is being relayed, a session watch,
click-to-view messages with per-reader marks, a join log. It has **no commands**: everything runs by itself and
is configured from the environment (README.md, "Settings"). Plain Node 22, no packages, one process. README.md
explains how each part works and what was measured about Discord's link fetching. Where it runs and where its
token comes from are in the owner's private notes.

## Layout
- `cibot.mjs`: wiring (probes, sentinel schedule, joins, presence, click-to-view presses, internal API).
  `src/api.mjs`: the internal API (gates list, post, trace) for the relays page. `src/config.mjs`: settings from
  the environment. `src/commands.mjs`: deletes the old `/ci` command. `src/canary.mjs`: the HTTP server for canary
  addresses. `src/perms.mjs`: channel permissions. `src/gate.mjs`: click-to-view marks and the trace.
  `src/ledger.mjs`: signs of life. `src/census.mjs`: read receipts. `src/discord.mjs`: REST and gateway.

## Test safely
- `node --test` runs everything (no network). `.githooks/pre-push` runs it too (`SPHERE_CHECKS=off` skips it).
- `test/bot.test.mjs` runs the whole bot against `test/fake-discord.mjs` (fake gateway and REST over IPC). A change
  to the wiring gets a case there first.
- Live tests only in a server made for testing. `CIBOT_DEBUG=1` adds `POST /debug/ci` on loopback (subs `probe`,
  `draw`, `join`, `leave`); it is off unless set and must stay off in the running copy.

## Never
- Never add a slash command again: the owner wants the bot to act by itself; the trace lives on the relays page.
- Never run two copies on one token: both would answer the same button press.
- Never replace the application's whole command list (`PUT .../commands`): the bot shares its application with
  another bot (relays). It only deletes its own old `/ci`.
- Never answer Discord's fetch of a canary. An answered fetch is cached for half an hour and hides every repost.
- Keep the permission restore at startup (`d0.restore`): a hunt from an older version may have saved a channel's
  permissions before it was interrupted.
- The internal API must keep refusing requests that carry proxy headers (it would otherwise be reachable through
  the public canary host) and must not exist without `CIBOT_API_KEY`.
- The bot does not read message text. Do not add the Message Content intent.
- No token, canary secret, API key or state file in the repo (`.env` and `data/` are ignored).
