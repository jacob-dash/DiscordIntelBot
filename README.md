# CI Bot

> [!WARNING]
> **Not supported and not really maintained.** This bot combines several older tools into one. I no longer play
> the games they were built for, consider this project unmaintained. Every part was audited and still works circa late 2026.
> Use it as is, and fork it if you want to take it further. This repo is mostly historical documentation about finding people leaking your discord server. And not, I will not provide you will support. 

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
show it. Four things still work against such a relay:

- **The session watch**, the only one that needs nothing from you. A relay has to stay connected to Discord, and
  the usual selfbot libraries sign in as "online" and never report idle; they do not follow the status the
  account's owner picked in their own app. The account is therefore online on desktop or web around the clock,
  also while its owner sleeps. The bot reports any such session after `ALWAYS_ON_HOURS` (12) and `/ci sessions` lists them from
  6 hours. A restart of the relay shows as a gap of a few seconds; the streak carries on and the gap is counted.
  It does not see a relay whose author changed the sign-in status to invisible, and it also lists any other
  program that holds an account online.
- **`/ci hunt mode:manual`**, if you can see where the copies end up. The bot posts a short code each round and
  you press *Seen there* or *Not seen*.
- **`/ci lurkers`**. A relay account is usually one that nobody uses. The list of members who can read the
  channel and have never shown a sign of life is short, and `/ci hunt quiet_days:30` tests only them.
- **`/ci gate`**. A relay cannot copy text it has to press a button for, unless it presses. If it does, it is in
  the reader list, the copy it leaks is marked as its own, and a relay that mirrors the button presses again for
  every reader on its side. A copy carries three marks: a reference code under the text, a pattern of single and
  double spaces, and wording. Spacing and the code are easy for a relay to clean out (ours presses once, keeps
  the answer, and normalises spaces, invisible characters and punctuation). Wording is not: write
  `{forms|goes up}` anywhere in the text and each reader is given one of the choices, eight such places tell 256
  readers apart, and `/ci trace` reads them from any part of a leaked copy. `/ci gates` also lists accounts that
  read while they showed as offline. With `link:true` each copy also ends with an address made for that reader,
  in angle brackets so Discord does not preview or fetch it for them (a follow-up message with previews turned off was fetched anyway, which named every reader): when that copy is posted anywhere on Discord,
  or opened by another service, the bot names the reader within about a minute, with no hunt.

### Read receipts: was it ever on a screen

The checks above depend on what a relay does with the text, or on the status its session shows. This one depends
on neither. A relay is a program: it receives a message over the gateway and never displays it. A person's app
displays it. Discord lets a bot see the difference:

- The small picture beside an embed's footer is not fetched when the message is posted. Discord's image proxy
  fetches it the first time an app asks for it, which is when the message is drawn on somebody's screen, and
  then once only. A footer picture whose address is used in one message is a read receipt.
- Status plays no part. An invisible account draws messages like any other, and a relay signed in as "online"
  draws none.

Two uses:

- **Every click-to-view answer carries one.** A person's app shows the answer within a second or two. If nothing
  displayed it `SHOWN_WAIT_SECONDS` (45) after the press, the bot reports **Pressed, never shown** and
  `/ci gates` lists the account. Tested live against our own relay: its press was reported, and the same press
  with an app displaying the answer was not.
- **`/ci census send:true`** asks every account that can read a channel and has shown no sign of life. Each gets
  a private thread with a ping and a card; nobody has to answer, opening it is enough. `/ci census` lists who
  opened theirs and who did not, `user:` asks one account, `close:true` deletes the threads. An account that
  never opens anything over several days is one nobody looks through, whatever status it shows.

Limits, measured or known:

- Not in direct messages. There Discord fetches every picture itself within a second of the post, with no app
  open, so the census uses threads in the server.
- An embed image or thumbnail does not work: Discord fetches those when the message is posted.
- A person who turned off embeds or link previews in their app draws no footer picture. The alert says so when
  the account has displayed other messages before.
- "Not opened" in a census also fits a person who is away or ignores pings. "Opened" is proof of a person;
  "not opened" grows into evidence with time and with a second census.
- A relay written to defeat this can ask the image proxy for the picture itself, as an app would. None of the
  public relays do. Our own relay does (its `src/draw.rs`), so this check does not catch it; against it the
  wording marks and the per-reader link are what is left.
- A relay riding on an account its owner also uses every day passes: a person does look through that account.
  Click-to-view wording marks and the per-reader link are what reach that case.

A relay on an account that a person also uses normally will not be in the lurker list. A person who screenshots
or retypes what they read is not a relay, and only click-to-view marks reach them.

## Verification: who is where, and who is who

Everything above watches what an account does. Verification asks the account itself. A member presses **Verify**,
signs in with Discord on the bot's page, and Discord's consent screen tells them what is shared: their name and the
list of servers they are in. From then on:

- **`/ci overlap <server>`** lists the members who are also in a given server, by id or part of its name: the
  server the leaks turn up in, a rival's, the home of a relay. Without a name it lists every other server that
  two or more members share, most shared first, which is how a server nobody told you about shows up.
- **`/ci verify watch:<server ids>`** reports a member of a watched server the moment they verify.
- **Same browser, same address.** Two accounts that verify from one browser belong to one person, and the bot
  says so as it happens, also when one of them has left or was banned earlier. The same address is reported as
  the weaker sign it is (a household or an office shares one).
- **`/ci whois`** shows when the account verified, from which country, how many servers it is in and which
  accounts it is linked to.

Access is the lever: give the verified role the right to read the channels worth protecting, and an account that
will not show its server list does not get in. It is the member's own choice and Discord shows them exactly what
is read, so say in the channel why you ask. A relay account can verify too, from a clean browser with a short
server list; what it cannot do is hide that its owner's other accounts, or the server it feeds, are on the list
when the same person verifies them carelessly. The page uses Discord's implicit grant: the bot reads the two
things once, keeps no token and needs no client secret.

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
| `/ci sessions [hours] [channel]` | Accounts that stayed online for that many hours (default 6) without going idle once, longest first. |
| `/ci gate <text> [channel] [title] [link]` | Posts a click-to-view message. Choices written as `{one\|other}` in the text give each reader one of them; `link` ends each copy with a link of its own. |
| `/ci verify [role] [channel] [watch]` | Sets the role verified members get, posts the Verify button, sets the watched servers. Alone: how many have verified. |
| `/ci overlap [server]` | Verified members who are also in that server, or every server two or more of them share. |
| `/ci gates` | Who pressed View on recent click-to-view messages, how often, and whose answer was never shown on a screen. |
| `/ci census [send] [channel] [role] [user] [everyone] [days] [close]` | Read-receipt census of quiet accounts: who opened their thread and who did not. |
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

| Setting | Meaning |
| --- | --- |
| `CIBOT_TOKEN` | The bot token. Required. |
| `CANARY_BASE` | Public address of the canary server, such as `https://canary.example.com`. |
| `PORT` | Port the canary server listens on. Default `8895`. |
| `DATA_DIR` | Folder for the state file. Default `./data`. |
| `GUILD_IDS` | Comma-separated server ids to work in. Default: every server the bot is in. |
| `NEW_ACCOUNT_DAYS` | Accounts younger than this are marked in the join log. Default `90`. |
| `ALWAYS_ON_HOURS` | Hours online without going idle before an account is reported. Default `12`. |
| `SHOWN_WAIT_SECONDS` | How long after a press the answer may stay undisplayed before "Pressed, never shown". Default `45`. |
| `CENSUS_MAX` | Most accounts one census asks. Default `200`. |
| `WATCH_PRESENCE` | `0` turns the presence watch off. |
| `GATE_REPEATS` | Presses of one click-to-view message by one account in a day before it is reported. Default `4`. |
| `PROBE_TEXT` | Default text of canary messages. |
| `CANARY_TITLE` | Title of the page a person sees when they open a canary link. Default `Notice`. |
| `CANARY_DAYS` | Days a canary is watched. Default `30`. |
| `EVE_BLACKLIST` | Comma-separated character names that `/ci lookup` flags. |

Run one copy only. Two copies would both answer the same command.

## What is stored

One JSON file in `DATA_DIR`: settings, canaries and their fetches, click-to-view texts, who pressed and whether the answer was displayed, the last census (who was asked and who opened it), when each
member last showed a sign of life, and how often each account has joined. No message text is read or kept.
For a canary fetched by something other than Discord, the address and browser of whoever fetched it are kept,
because that is the point of a canary. During a hunt the channel's original permissions are saved first, and a
bot that is stopped or crashes mid-round puts them back when it starts again. For a verified member: when, the
servers the account is in (id and name), a random id of the browser, the country, and a keyed hash of the
address that can be compared but not read back. The sign-in token is used once and not kept.

## Tests

```bash
node --test
```

The hunt is tested against simulated relays: plain, self-protecting, on an administrator account, pausing by
coincidence, and with missed canaries. Permissions, fetch classification, canary addresses and click-to-view
marks and the session watch have their own tests. None of them touch the network.

## History

This repository held two Python bots from 2023 (`cibot.py`, `intelbot.py`). Their relay check relied on Discord
fetching an image once per server, which stopped working, and `/burnrelay` went through members one at a time
with a line you had to find on the hostile side by hand. Both are replaced by this bot and remain in the git
history. `/split_role` is gone because a hunt does the halving itself; the web-client watch became the presence
watch.
