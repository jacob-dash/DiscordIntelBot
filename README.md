# CI Bot

> [!WARNING]
> **Not supported and not really maintained.** This bot combines several older tools into one. I no longer play
> the games they were built for, consider this project unmaintained. Support will not be provided. Every part was audited and still works circa late 2026.
> Use it as is, and fork it if you want to take it further. This repo is mostly historical documentation about finding people leaking your discord server.

A Discord bot for counter-intelligence: it finds out whether a channel is being relayed to another server, tells
which account reads for somebody else, and keeps a record of who joins and leaves.

A *relay* is an account that sits in your server and copies messages from your channels into somebody else's.
Most are self-bots: a normal user account driven by a program.

The bot has no commands. Everything below runs by itself and is reported in a channel; what it does where is set
in its settings (see [Settings](#settings)). One process, plain Node 22, no packages. It uses about 25 MB of
memory.

## What it does

| | |
| --- | --- |
| **Canaries** | Posts a link and an embed image that only it knows, on a schedule, and sees whether they are posted a second time anywhere on Discord. Answers within 11 seconds. |
| **Late copies** | Any later repost of a canary, hours or weeks later, and any fetch from another service (Telegram, Slack, a script) is reported. |
| **Signs of life** | Remembers who has ever written, typed, reacted, joined voice, gone idle or opened a message in their app. Alerts say when an account has never shown one. |
| **Click to view** | A message that is only shown to whoever presses a button. Every reader is logged and gets a copy marked as theirs, and an account that presses for other people is reported. Posted, listed and traced through the [internal API](#internal-api). |
| **Session watch** | Reports accounts whose session stays online for many hours without ever going idle, which is what a relay's own connection looks like, and accounts with a second session open. Needs no access to the relay. |
| **Verification** | Members sign in with Discord once. The bot then knows which other servers each account is in and which accounts came from the same browser or address. |
| **Join log** | Posts every join and leave with the account's age, the invite used and who made it, earlier visits and roles held. |

## How the canary works

When a message with a link is posted, Discord fetches the link to build the preview. It does the same for the
image of an embed. That fetch comes from Discord, not from the reader, so one message normally means one fetch.

Two things about those fetches make a copy visible (measured in December 2026):

1. **Discord does not share a fetch that is still waiting.** It remembers a finished answer for 25 to 40 minutes
   and reuses it everywhere, but while the first fetch is still open, every other post of the same address sends
   a fetch of its own.
2. **A fetch that never gets an answer is forgotten after about three minutes.** From then on, any post of that
   address is fetched again, however much later.

So the bot's canary server never answers Discord. A relay that copies the message within a few seconds causes a
second fetch straight away, and a person pasting it somewhere the next day causes one then. The 2023 version of
this trick (a second fetch per server) stopped working when Discord began caching; this one does not depend on
which server asks. The one blind spot is a copy posted between about 5 seconds and 3 minutes after the previous fetch, while Discord still remembers that the address did not answer.

Discord fetches an embed image for two reasons: once when the message is posted, with an `Accept` header, and
again whenever somebody's app shows the image in a new size, without one. Only the first kind is counted, so
people looking at the channel do not cause false alarms. In testing, 16 of 16 uncopied canaries were fetched
once, and every canary copied by a relay was fetched twice.

A probe posts two messages, because relays differ in what they copy: one with the link in its text, one with an
embed image. They are deleted when the probe is over. Channels listed in `SENTINELS` are probed about every so
many hours, at uneven times, and only a copy is reported.

## What it cannot see

A relay that breaks every link and drops embed images leaves nothing for Discord to fetch, and no canary will
show it. Two things still work against such a relay:

- **The session watch**, the only one that needs nothing from you. A relay has to stay connected to Discord, and
  the usual selfbot libraries sign in as "online" and never report idle; they do not follow the status the
  account's owner picked in their own app. The account is therefore online on desktop or web around the clock,
  also while its owner sleeps. The bot reports any such session after `ALWAYS_ON_HOURS` (12). A restart of the
  relay shows as a gap of a few seconds; the streak carries on and the gap is counted. It does not see a relay
  whose author changed the sign-in status to invisible, and it also reports any other program that holds an
  account online.
- **Click to view.** A relay cannot copy text it has to press a button for, unless it presses. If it does, it is
  in the reader list, the copy it leaks is marked as its own, and a relay that mirrors the button presses again
  for every reader on its side (reported after `GATE_REPEATS` presses in a day). A copy carries three marks: a
  reference code under the text, a pattern of single and double spaces, and wording. Spacing and the code are
  easy for a relay to clean out (ours presses once, keeps the answer, and normalises spaces, invisible characters
  and punctuation). Wording is not: write `{forms|goes up}` anywhere in the text and each reader is given one of
  the choices, eight such places tell 256 readers apart, and the trace reads them from any part of a leaked
  copy. The reader list also shows accounts that read while they showed as offline. With `link` on, each copy
  also ends with an address made for that reader, in angle brackets so Discord does not preview or fetch it for
  them (a follow-up message with previews turned off was fetched anyway, which named every reader): when that
  copy is posted anywhere on Discord, or opened by another service, the bot names the reader within about a
  minute.

### Read receipts: was it ever on a screen

The checks above depend on what a relay does with the text, or on the status its session shows. This one depends
on neither. A relay is a program: it receives a message over the gateway and never displays it. A person's app
displays it. Discord lets a bot see the difference:

- The small picture beside an embed's footer is not fetched when the message is posted. Discord's image proxy
  fetches it the first time an app asks for it, which is when the message is drawn on somebody's screen, and
  then once only. A footer picture whose address is used in one message is a read receipt.
- Status plays no part. An invisible account draws messages like any other, and a relay signed in as "online"
  draws none.

**Every click-to-view answer carries one.** A person's app shows the answer within a second or two. If nothing
displayed it `SHOWN_WAIT_SECONDS` (45) after the press, the bot reports **Pressed, never shown**, and the reader
list keeps the account. Tested live against our own relay: its press was reported, and the same press with an
app displaying the answer was not.

Limits, measured or known:

- Not in direct messages. There Discord fetches every picture itself within a second of the post, with no app
  open, so a receipt is never sent in one.
- An embed image or thumbnail does not work: Discord fetches those when the message is posted.
- A person who turned off embeds or link previews in their app draws no footer picture. The alert says so when
  the account has displayed other messages before.
- A relay written to defeat this can ask the image proxy for the picture itself, as an app would. None of the
  public relays do. Our own relay does (its `src/draw.rs`), so this check does not catch it; against it the
  wording marks and the per-reader link are what is left.
- A relay riding on an account its owner also uses every day passes: a person does look through that account.
  Click-to-view wording marks and the per-reader link are what reach that case.

## Verification: who is where, and who is who

Everything above watches what an account does. Verification asks the account itself. A member presses **Verify**,
signs in with Discord on the bot's page, and Discord's consent screen tells them what is shared: their name and the
list of servers they are in. From then on, as it happens:

- **In a watched server.** A member who is also in one of the servers in `VERIFY_WATCH` (the server the leaks
  turn up in, a rival's, the home of a relay) is reported the moment they verify.
- **Same browser, same address.** Two accounts that verify from one browser belong to one person, and the bot
  says so, also when one of them has left or was banned earlier. The same address is reported as the weaker sign
  it is (a household or an office shares one).

Members reach the page through a link to `<CANARY_BASE>/verify?g=<server id>`: post it in the server, for example
as a link button. Verified members get the role in `VERIFY_ROLE`; without one the page refuses the server.

Access is the lever: give the verified role the right to read the channels worth protecting, and an account that
will not show its server list does not get in. It is the member's own choice and Discord shows them exactly what
is read, so say in the channel why you ask. A relay account can verify too, from a clean browser with a short
server list; what it cannot do is hide that its owner's other accounts, or the server it feeds, are on the list
when the same person verifies them carelessly. The page uses Discord's implicit grant: the bot reads the two
things once, keeps no token and needs no client secret.

## Where it reports

Joins and leaves go to `JOIN_CHANNEL`, or else to a channel named `system-messages`. Alerts (relayed channels,
canaries posted again or opened elsewhere, never-idle and second sessions, presses, verification findings) go to
`LOG_CHANNEL`, or else to a channel named `ci-log`, or else to the join channel.

Earlier versions had a slash command, `/ci`. The bot now deletes it from each server when it starts (only that
command: the application may be shared with another bot, so the command list is never replaced as a whole).

## Internal API

The click-to-view messages and the trace ("whose copy is this leaked text?") are for a page of your own, such as
an admin site, not for Discord. Set `CIBOT_API_KEY` and call the bot's port from your network with
`Authorization: Bearer <key>`. A request that carries proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`,
`X-Real-IP`, `X-Sphere-Auth`) is never answered, key or not, so the API cannot be reached through the public
canary address. Without a key the API does not exist.

| Route | What it does |
| --- | --- |
| `GET /api/v1/gates` | Click-to-view messages, newest first: text, readers, accounts that pressed more than once, read while shown offline, or whose answer was never shown. |
| `POST /api/v1/trace` `{"found": "..."}` | Whose copy a leaked text is: the six-character reference code, or the text as it was copied. Returns the reader, the message and what matched (code, spacing or wording). |
| `POST /api/v1/gate` `{"channel", "text", "title"?, "link"?}` | Posts a click-to-view message. `{one\|other}` in the text gives each reader one of the choices; `link` ends each copy with an address of its own. |

Answers are JSON; errors are `{"error": "..."}` with a 4xx status.

## Setup

### 1. The bot account

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and copy
   the bot token.
2. Under **Bot → Privileged Gateway Intents**, turn on **Server Members Intent**. **Presence Intent** is
   optional: without it the presence watch is off and everything else works. The bot never reads message text
   and does not need Message Content.
3. Invite it with the `bot` scope. The simplest permission is Administrator. The minimum is View Channels, Send
   Messages, Embed Links and Manage Server (to see which invite a member used), plus Manage Roles for
   verification.

### 2. The canary address

Canaries need a public HTTPS address that reaches the bot's port, for example a subdomain behind a reverse proxy
or a tunnel. The proxy must pass the `User-Agent` and `Accept` headers through and must not cache: canary paths
have no file extension so that Cloudflare leaves them alone. Without an address the bot still runs joins,
presence and signs of life.

Verification uses the same address. Add `<address>/verify` as a redirect under **OAuth2** in the Developer
Portal, give the bot Manage Roles and put its role above the one verified members get.

### 3. Run

```bash
git clone https://github.com/jacob-dash/DiscordIntelBot.git
cd DiscordIntelBot
cp .env.example .env      # fill it in
node --env-file=.env cibot.mjs
```

Or with Docker:

```bash
docker build -t cibot .
docker run -d --name cibot --env-file .env -v cibot-data:/data -p 8895:8895 cibot
```

## Settings

| Setting | Meaning |
| --- | --- |
| `CIBOT_TOKEN` | The bot token. Required. |
| `CANARY_BASE` | Public address of the canary server, such as `https://canary.example.com`. |
| `PORT` | Port the canary server listens on. Default `8895`. |
| `DATA_DIR` | Folder for the state file. Default `./data`. |
| `GUILD_IDS` | Comma-separated server ids to work in. Default: every server the bot is in. |
| `LOG_CHANNEL` | Channel id(s) for alerts, one per server. Default: `ci-log`, else the join channel. |
| `JOIN_CHANNEL` | Channel id(s) for joins and leaves, one per server. Default: `system-messages`. |
| `SENTINELS` | Channels probed on a schedule: `channel:hours` pairs, comma-separated, such as `123:6,456:12`. Default: none. |
| `PROBE_TEXT` | Text of canary messages. |
| `CIBOT_API_KEY` | Key for the [internal API](#internal-api). Default: no API. |
| `VERIFY_ROLE` | Role id(s) verified members get, one per server. Without one, verification is off. |
| `VERIFY_WATCH` | Server ids: a member who verifies and is in one of them is reported. |
| `NEW_ACCOUNT_DAYS` | Accounts younger than this are marked in the join log. Default `90`. |
| `ALWAYS_ON_HOURS` | Hours online without going idle before an account is reported. Default `12`. |
| `SHOWN_WAIT_SECONDS` | How long after a press the answer may stay undisplayed before "Pressed, never shown". Default `45`. |
| `WATCH_PRESENCE` | `0` turns the presence watch off. |
| `GATE_REPEATS` | Presses of one click-to-view message by one account in a day before it is reported. Default `4`. |
| `CANARY_TITLE` | Title of the page a person sees when they open a canary link. Default `Notice`. |
| `CANARY_DAYS` | Days a canary and a click-to-view message are kept. Default `30`. |

Run one copy only. Two copies would both answer the same button press.

## What is stored

One JSON file in `DATA_DIR`: settings, canaries and their fetches, click-to-view texts, who pressed and whether
the answer was displayed, when each member last showed a sign of life, and how often each account has joined. No
message text is read or kept. For a canary fetched by something other than Discord, the address and browser of
whoever fetched it are kept, because that is the point of a canary. For a verified member: when, the servers the
account is in (id and name), a random id of the browser, the country, and a keyed hash of the address that can be
compared but not read back. The sign-in token is used once and not kept.

## Tests

```bash
node --test
```

Permissions, fetch classification, canary addresses, click-to-view marks and the trace, the internal API, the
settings, the session watch and verification have their own tests. `test/bot.test.mjs` runs the whole bot
against a fake Discord (`test/fake-discord.mjs`). None of them touch the network.

## History

This repository held two Python bots from 2023 (`cibot.py`, `intelbot.py`). Their relay check relied on Discord
fetching an image once per server, which stopped working, and `/burnrelay` went through members one at a time
with a line you had to find on the hostile side by hand. Both were replaced by this bot and remain in the git
history. Version 2 had a `/ci` command with hunts (hiding a channel from half of the suspects, round after
round), a census of quiet accounts, member lists and a game-specific lookup. Version 3 dropped the command and
everything only it could start, and kept what runs by itself; the earlier code is in the git history.
