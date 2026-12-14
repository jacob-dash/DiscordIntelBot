# CI Bot

A Discord bot for counter-intelligence: it finds out whether a channel is being relayed to another server, which
account is doing it, and it keeps a record of who joins and leaves.

A *relay* is an account that sits in your server and copies messages from your channels into somebody else's.
Most are self-bots: a normal user account driven by a program.

One process, plain Node 22, no packages. It uses about 25 MB of memory.

## What it does

| | |
| --- | --- |
| **Canaries** | Posts a link and an embed image that only it knows, and sees whether they are posted a second time anywhere on Discord. Answers within 11 seconds. |
| **Hunts** | Finds the account behind a relay by hiding the channel from half of the remaining suspects, round after round. About ten rounds for a thousand members. |
| **Late copies** | A canary left in place reports any repost, hours or weeks later, and any fetch from another service (Telegram, Slack, a script). |
| **Signs of life** | Remembers who has ever written, typed, reacted, joined voice or gone idle, and lists the members who can read a channel and never have. |
| **Click to view** | Posts a message that is only shown to whoever presses a button. Every reader is logged and gets a copy marked as theirs, and an account that presses for other people is reported. |
| **Presence watch** | Reports accounts that stay online for many hours without ever going idle, and accounts with a second session open. |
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
embed image. They are deleted when the probe is over unless you ask to keep them.

## How a hunt works

1. Two or three canaries confirm that the channel is being copied.
2. The bot hides the channel from half of the members who can see it (one permission edit) and posts a canary.
   Still copied: the relay is in the other half. Not copied: it is in the hidden half. Permissions go back after
   each round, which takes 5 to 35 seconds.
3. "Not copied" has to hold for three canaries in a row, and before an account is named the decisive round is
   run again.

Many relays switch themselves off for a while when their own account's permissions change. That does not save
them. A control canary shows that the relay has stopped, the bot waits for it to come back, checks that changes
to other members do not silence it, and then names the account whose change did, after seeing it happen twice.
The owner and administrators cannot have a channel hidden from them, so they are tested the same way: the bot
adds an empty overwrite that changes nobody's access and watches for the relay to go quiet.

Results a hunt can end with:

| Result | Meaning |
| --- | --- |
| Relay account found | One account, with the rounds that led to it. |
| Among the administrators | Still copied with the channel hidden from everyone it can be hidden from, and no reaction to being marked. Remove Administrator from accounts that do not need it and hunt again. |
| Stops on any change | The relay pauses whenever the channel's permissions change, whoever they concern. Halving cannot single it out. |
| Nothing to find | No copy was seen. |

## What it cannot see

A relay that breaks every link and drops embed images leaves nothing for Discord to fetch, and no canary will
show it. Three things still work against such a relay:

- **`/ci hunt mode:manual`**, if you can see where the copies end up. The bot posts a short code each round and
  you press *Seen there* or *Not seen*.
- **`/ci lurkers`**. A relay account is usually one that nobody uses. The list of members who can read the
  channel and have never shown a sign of life is short, and `/ci hunt quiet_days:30` tests only them.
- **`/ci gate`**. A relay cannot copy text it has to press a button for, unless it presses. If it does, it is in
  the reader list, the copy it leaks is marked as its own, and a relay that mirrors the button presses again for
  every reader on its side.

A relay on an account that a person also uses normally will not be in the lurker list. A person who screenshots
or retypes what they read is not a relay, and only click-to-view marks reach them.

## Commands

Everything is under `/ci` and only administrators can use it. Answers are shown only to you; results that matter
later are also posted in the log channel.

| Command | What it does |
| --- | --- |
| `/ci probe [channel] [text] [keep]` | Posts canaries and says whether they were copied. `keep` leaves them in place so later reposts are caught. |
| `/ci hunt [channel] [mode] [role] [quiet_days]` | Finds the relaying account. `mode:manual` asks you each round instead of using canaries. `role` and `quiet_days` narrow who is tested. |
| `/ci stop` | Stops the running hunt and puts permissions back. |
| `/ci sentinel <channel> <hours>` | Probes a channel about every so many hours, at uneven times. Only a copy is reported. `0` turns it off. |
| `/ci lurkers [channel] [days]` | Members who can read the channel and have shown no sign of life. |
| `/ci gate <text> [channel] [title]` | Posts a click-to-view message. |
| `/ci gates` | Who pressed View on recent click-to-view messages, and how often. |
| `/ci trace <found>` | Whose copy a leaked text is: paste the six-character reference code, or the text exactly as it was copied. |
| `/ci whois <user>` | Account age, join date, invite used, sessions seen, signs of life, hunts that named them. |
| `/ci status` | Settings, canaries that were posted again, recent hunts. |
| `/ci set [log] [joins] [text]` | The channel for alerts, the channel for joins and leaves, the default text of canary messages. |
| `/ci search <text>` | Members whose name contains the text (a corp ticker, for example), with their top roles. |
| `/ci copyperms <source> <target>` | Copies permission overwrites from one channel to another. |
| `/ci lookup <character_id>` | EVE Online character: corporation, alliance, kills and losses. |

Without `/ci set`, joins and leaves go to a channel named `system-messages`, and alerts to a channel named
`ci-log` if there is one, otherwise to the same channel.

## Setup

### 1. The bot account

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and copy
   the bot token.
2. Under **Bot → Privileged Gateway Intents**, turn on **Server Members Intent**. **Presence Intent** is
   optional: without it the presence watch is off and everything else works. The bot never reads message text
   and does not need Message Content.
3. Invite it with the `bot` and `applications.commands` scopes. The simplest permission is Administrator. The
   minimum is View Channels, Send Messages, Embed Links, Manage Permissions (to hide a channel during a hunt)
   and Manage Server (to see which invite a member used).

The bot adds one command, `/ci`, in each server it is in, and leaves any other command of the same application
alone, so it can share an application with another bot.

### 2. The canary address

Canaries need a public HTTPS address that reaches the bot's port, for example a subdomain behind a reverse proxy
or a tunnel. The proxy must pass the `User-Agent` and `Accept` headers through and must not cache: canary paths
have no file extension so that Cloudflare leaves them alone. Without an address the bot still runs joins,
presence, signs of life, click-to-view and manual hunts.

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

| Setting | Meaning |
| --- | --- |
| `CIBOT_TOKEN` | The bot token. Required. |
| `CANARY_BASE` | Public address of the canary server, such as `https://canary.example.com`. |
| `PORT` | Port the canary server listens on. Default `8895`. |
| `DATA_DIR` | Folder for the state file. Default `./data`. |
| `GUILD_IDS` | Comma-separated server ids to work in. Default: every server the bot is in. |
| `NEW_ACCOUNT_DAYS` | Accounts younger than this are marked in the join log. Default `90`. |
| `ALWAYS_ON_HOURS` | Hours online without going idle before an account is reported. Default `12`. |
| `WATCH_PRESENCE` | `0` turns the presence watch off. |
| `GATE_REPEATS` | Presses of one click-to-view message by one account in a day before it is reported. Default `4`. |
| `PROBE_TEXT` | Default text of canary messages. |
| `CANARY_TITLE` | Title of the page a person sees when they open a canary link. Default `Notice`. |
| `CANARY_DAYS` | Days a canary is watched. Default `30`. |
| `EVE_BLACKLIST` | Comma-separated character names that `/ci lookup` flags. |

Run one copy only. Two copies would both answer the same command.

## What is stored

One JSON file in `DATA_DIR`: settings, canaries and their fetches, click-to-view texts and who pressed, when each
member last showed a sign of life, and how often each account has joined. No message text is read or kept.
For a canary fetched by something other than Discord, the address and browser of whoever fetched it are kept,
because that is the point of a canary. During a hunt the channel's original permissions are saved first, and a
bot that is stopped or crashes mid-round puts them back when it starts again.

## Tests

```bash
node --test
```

The hunt is tested against simulated relays: plain, self-protecting, on an administrator account, pausing by
coincidence, and with missed canaries. Permissions, fetch classification, canary addresses and click-to-view
marks have their own tests. None of them touch the network.

## History

This repository held two Python bots from 2023 (`cibot.py`, `intelbot.py`). Their relay check relied on Discord
fetching an image once per server, which stopped working, and `/burnrelay` went through members one at a time
with a line you had to find on the hostile side by hand. Both are replaced by this bot and remain in the git
history. `/split_role` is gone because a hunt does the halving itself; the web-client watch became the presence
watch.
