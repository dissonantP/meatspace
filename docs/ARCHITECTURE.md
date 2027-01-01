# Architecture

How the pieces fit together. Agents, roles and hosts are in [[docs/AGENTS|AGENTS]], who manages whom in [[docs/CHAIN_OF_COMMAND|CHAIN_OF_COMMAND]], shells in [[docs/TERMINALS|TERMINALS]].

## Layout

An npm workspace in strict TypeScript:

- `shared/`: the API contract as zod schemas, used directly as TypeScript source by the server and the UI.
- `server/`: the Hono server on Node. `src/app.ts` builds the app, `src/main.ts` listens, and each feature gets its own folder (such as `src/health/`) that owns its domain, storage and routes. In production it also serves the built UI.
- `web/`: the React UI (Vite). Styling is a placeholder. `src/app/` is the App tab and `src/debug/` holds the debug views; behaviour belongs in the server and its API, not in the UI.

The web UI has two tabs: App, the real UI (being rebuilt on spaces), and Debug, with plain views of each feature.

On a Linux service it's two processes: the server, and the holder that runs this machine's agents and outlives it (`server/src/agents/holder/`). Another machine with the client has the same two, the client and a holder, and the server works with every holder in the same way ([[docs/AGENTS|AGENTS]], "The holder").

Tests use Vitest; lint and formatting use Biome. Both are configured once at the root.

## Other machines

A space can live on another machine, always by a command the server runs, such as `ssh`. Either that starts each thing there (agents, files and terminals only), or it connects to the Meatspace client running there, which is the way being built on.

- The client (`server/src/client/`, bundled to one file of its own) is the server's code running on the machine: the same modules for folders, files, repos, Sites and agent CLIs. It's a service there, or on a Linux without a service manager a process that `attach` starts if none runs (`client/detached.ts`). The server runs `meatspace-client attach` on the machine, which joins its input and output to the service's socket, and speaks HTTP/2 over that, always asking, never asked (`server/src/machines/`).
- The rest of the server doesn't know where a space is. `Host` (`agents/hosts.ts`) gives each host's work with folders and files, its agent processes and its terminals; behind it is this machine, SSH or a client.
- Agents there outlive a dropped connection and a restart of the server: the server attaches to what runs them again and catches up ([[docs/AGENTS|AGENTS]], "The holder"). Whether this server or this client is replaced, that's one path.
- The client serves the Sites there itself, from a process of its own, at the address the user gave that machine; the server only tells it which there are and sends the browser there. The client also keeps what their pages put in `localStorage`, which the browser refuses them there (`client/site-storage.ts`); cookies and IndexedDB stay unavailable. What their handlers tell agents waits at the client until the server has taken it (`server/src/machines/sites.ts`).
- What the agents on another machine may do to others and to Meatspace is their level (`machines/levels.ts`): the user's choice for each host in `settings.json`, or for one space there (`machines/space-levels.ts`). `isRemote` says where something runs; `MachineLevels` says whether it's trusted, and takes the space as well as the host. A new way for one agent's words to reach another has to ask it, as `Chain.notSend` does for inboxes and `machines/told.ts` for what's shown of an agent, and keeps who said them (`originOf`), not only the machine.
- Every machine is assumed hacked by the server, and the server by the client: what each allows the other is in [[docs/SECURITY|SECURITY]], "The Meatspace client".
- Versions: the first line each side says and `/status` never change; `PROTOCOL` (`machines/hello.ts`) goes up when an older client couldn't do its work any more; `RELEASE` (`client/release.ts`) when machines should update. How to make a release is in [[docs/DEVELOPMENT|DEVELOPMENT]].
- `npm run build` packs the client and `deploy/client/install.sh` into one script, `server/dist/meatspace-client.sh`, which the user gives to a shell on the machine (`scripts/pack-client.ts`).

## Linked Meatspaces

A link joins two Meatspaces (`linked/`). What each side may do is in [[docs/SECURITY|SECURITY]], "Linked Meatspaces".

- Each side keeps its own record of a link (`linked/store.ts`: how it's reached, what it gives, what waits), apart from spaces and sessions. What's on the wire, its limits and how it's cleaned is `shared/src/linked.ts`.
- One small versioned API crosses it (`net/link-socket.ts`, `linked/served.ts`). A version only gains fields and kinds, unknown ones are skipped, and what's restricted is enforced by the receiving side, so the two needn't update together; "update needed" shows where that isn't enough.
- **A link of its own:** only one side has to be reachable. It runs the link command there twice over SSH, so that each side can ask over one pipe what the other serves (`linked/peers.ts`, `linked/hello.ts`; HTTP/2 as the client's connection).
- **A link that comes with a machine:** the client on that machine passes `/linked/v1/*` on to the Meatspace there (`client/local-meatspace.ts`). Only the adding side asks, so what the other has to say waits until it's collected (`linked/others.ts`).
- Agents use `message_agent` with an address `list_spaces` gives them (`linked/linking.ts`). A message arrives in an inbox as any other does, with the address to answer it at.
- **Workers** (`linked/workers.ts`): `start_worker` with a linked space as `under` sends an order, which the other side makes as a space of its own tree, with a task there linked to the part here. Reports and how the task stands come back with what a link already carries. An order has an id, so one sent again makes nothing more.
- **Taking** (`linked/taking.ts`): each side offers its own items (`linked/offering.ts`) and the other asks what's offered every half minute. What's followed is kept in `<config>/taking.json` and `<config>/taking/`, and written by the client's applier with a manifest there; review uses the choices of `instructions/sharing.ts`.
- Who said what is an entry's `origin` (`chain/origin.ts`): the user, an agent or Meatspace, and here or which link.
- **Sites** are the one thing that doesn't cross the link: the link gives the path of a keyed address (`linked/sites.ts`), and the user's browser gets the Site straight from its own Meatspace at the https address typed in the link's settings, or else the one that side says. Its pages are served as a machine's Sites are, by `site/keyed.ts`, which the client shares.

## Scheduled commands

A schedule's shell command (`server/src/tasks/`) runs on the machine its space was on when it was saved (the task's `machine`, set by the server; none, saved before there was this: Meatspace's), through `HostWork.run`: on Meatspace's machine the server runs it itself, on another its client does (`POST /commands`, `client/commands.ts`). Hosts without the client run none. Both run it with the same code (`tasks/command.ts`): `sh -c` in a process group of its own, the last 64 KB of output, an optional timeout.

- A command whose space has since moved to another machine doesn't run (`held`) until the user has it run there (`POST /api/tasks/:id/here`, the user's only) or saves a new command, folder or space, which makes it the space's machine's. One on Meatspace's machine that names its folder goes on there wherever its space is.
- A command on another machine lasts as long as the request for it: stopping it, a dropped connection, a restart of the server or of the client all end it. Nothing is made up for a machine that's offline when a command is due: the run fails.

## Which machine runs Meatspace

A machine's id and the role "runs Meatspace" are two things. settings.json's `runsOn` names the id of the machine the server is on (`local` unless set), and only the server's own code asks it (`server/src/agents/off-machine.ts`; the UI gets it from `/api/health`).

- A space or session that names no host is on the machine `local`, whichever runs Meatspace. Ask `hostOf`, never compare the `host` field.
- What's kept of where words came from (`fromHost`, `hosts`) names only other machines, so naming none means from here. Write it with `remoteHostOf`, and ask `trustedFrom` and `heardFrom` about it.
- No host in `hosts` can have the `runsOn` id, so no other machine can pose as Meatspace's.

`runsOn` moves nothing, and isn't simply set back: Home is stored with the id it had. Nor is it to be given an id another machine has had: what's stored under that id would read as Meatspace's own. Moving Meatspace to another machine also needs its data and folders there, the old machine set up as a host, and a decision on what's stored with no `fromHost`: it was the old machine's, and would read as the new one's.

## Background work

Meatspace's own work with an agent CLI (summaries, briefings, descriptions, daily goals, the needs-you judge, the reading of how a machine's own files differ, color schemes) runs on one machine: Meatspace's, unless the user picked another in Admin › Summaries & background work (settings.json's `summaries.host`, the user's only). `server/src/background/` is the path to it, and the plan the usage bar shows is that machine's. Login and usage checks of a machine's own agents are apart, and always each machine's.

- The machine picked is given every chat these are written from, and what it writes reaches every agent, so only one with Full access can be. It's never changed or bypassed for the user: a machine that can't do the work (offline, an older client, logged out, no longer Full access) fails it with why, and nothing is sent anywhere else. Removing it is refused while it's picked.
- On another machine the client runs it (`POST /writer`, `client/writer.ts`): the server sends the prompt and a model, never a command. Both sides run the CLI with the same code (`background/run.ts`).
- Nothing queues for a machine that's away. Branch summaries, roll-ups and daily goals are written from the log when next asked, descriptions back off, and the judge keeps each space's newest turn. A briefing that goes with a message meanwhile has its facts only, and what it covered isn't briefed again, as with any failed summary.
- `summaries.command` and `usage.command` in settings.json apply to Meatspace's machine only.

## Ephemeral environments

`server/src/environments/`: the user's kinds (commands to make, reach and delete a machine; `environmentKinds` in `settings.json`) and the environments made of them, recorded in `<config>/data/environments.json` before anything runs. Each is also an ordinary client host of the same name, so levels, sleep, accounts and spaces need nothing of their own. Meatspace knows no vendor.

## Instructions

`/api/instructions` reads and saves Claude Code's own instruction files, and nothing else on disk: the global `CLAUDE.md` in `~/.claude` (set `MEATSPACE_CLAUDE_DIR`) and the text files of each skill in `~/.claude/skills/<name>/`, which can also be created (with `name` and `description` frontmatter) and deleted. Every path is resolved by realpath and must stay inside its root; hidden files, binary files and names that may hold secrets (`.env*`, keys, certificates, credentials, tokens) are never listed, read or written. Saves need the version the file was loaded at as If-Match (`absent` to create a missing file), so an edit made on disk since is a 412.

## Workflows

A workflow is one of the user's flowcharts, a JSON file in `<config>/data/flows`, edited in CC Workflow Studio's editor (`server/src/flows/`). There's no engine: a space's agent is given its instructions (`flows/prompt.ts`; what differs by CLI is in `agents/cli/workflows.ts`) and follows the chart itself, when it's run, typed as `/name`, scheduled, or fetched with the `get_workflow` tool. A session is told the list of those it may start by itself. Running one that an agent last saved, by hand or on a schedule, is refused on another machine until the user saves it. The API is `/api/flows`.

## The tracker

The user's tasks: one store that the global tracker and a space's own board (its Tasks tab, also dropped down above the chat) both read (`server/src/requests/`). In the code and the API they're requests (`/api/requests`), as "tasks" are schedules.

- A task belongs to a space, its home, and can have subtasks, whose homes can be any spaces, wherever those are in the tree. A view lists the topmost of the tasks it has: the global one of all of them, a space's of those that are its own or that it's on. The rest show under theirs.
- `tracker.ts` keeps one current task for each space. Inbox entries and schedules carry the id of the task the turn that made them was on, and a turn they start puts the space on it. The user's own messages leave it as it is, until the agent says otherwise; after a turn about no task, they go back to the one before. A message from another machine without full access moves a space only to a task of its own.
- Agents keep the tasks with the `tracker` tool. Handing work on, they name the part they hand over (`task` in `message_agent`, `start_worker` and `create_space`), which becomes a subtask there. An agent can finish, remove or move only its own space's tasks and what's under them. Nothing checks afterwards whether an agent did any of it.
- How a task stands isn't stored: `standing.ts` works it out on each request from the spaces on it, their agents' states and permission requests, the "needs you" markers, the inboxes, one-time schedules and usage-limit pauses. It stands as the most pressing of itself and its open subtasks. Something going on in a space that's about no task gets a card of its own (`board.ts`).
- An unfinished task with nothing going on for it is started again by Meatspace (`starter.ts`, once a minute): one at a time, when its space's agent is free, by an inbox entry of kind `tracker`. Until then it's queued. That happens once for each task: left again, it waits for the user, as does one whose turn they stopped. An agent can make a task wait for another one, which then starts it. The board and the starter read the same function, so what's shown as queued does start. The hold, a deploy's wait and the usage limit hold these starts too.
- What's blocked says what is asked: the permission or question that waits, what the agent said it needs, or the end of the reply that asked, which `spaces/needs-you.ts` keeps. The user can put aside exactly what's asked now; anything asked later is blocked on them again.
- `<config>/data/requests.json` has the tasks, and for each space its current task, what it needs the user for and what they put aside. A task keeps which machine's agent wrote its title: an agent on another one isn't given it unless that machine has full access, the user reworded it or sends feedback on it. `import.ts` translates what was stored before, once.
- The board is at `/tracker`, one space's at `/tracker/<spaceId>`.

## Daily goals

The user's todos, and an entry for each past day (`server/src/daily/`, `/api/daily`, the page `/daily`).

- A todo has the day it's for and the day it was done. Nothing moves it at night: an open one counts as today's from its day on.
- When the day ends (midnight, or the hour set in Admin, General), every past day still missing an entry is written. The summarizer is asked twice, so agents' work can't end up in what the user did: once with the messages the user wrote and what each was answering, once with the agents' log. A part that fails is tried again an hour later, and one the user corrected is never written over.
- The activity log keeps what the user wrote in a prompt of theirs (`wrote`), as typed. Prompts an agent sends through the API aren't marked as theirs, and answers given on another machine's Site are left out, as an agent's message there could pose as one.
- `<config>/data/daily.json` has the todos and entries, `<config>/data/daily/<day>.json` the user's messages of that day.
- Agents on this machine read it with the `daily_goals` tool, by day or by plain text search. Of the agents on other machines only those with full access have it, and only the user can change it.

## Activity log

Everything agents do is recorded as it happens in `<config>/data/log/<session id>.jsonl`, one JSON event per line: sessions created (with their role), loaded, put to sleep, woken and crashed, prompts, whole agent messages and thoughts (streamed chunks merged), turn ends, the turns an agent starts by itself and those run again after a login, background work, tool calls (status changes, with input and output cut short), permission requests and questions with their answers, permission mode changes (by us or by the agent), and errors. The event types are our own (`ActivityEvent` in `shared/src/activity.ts`), versioned, rather than raw ACP updates. History replayed on `session/load` isn't logged again. `server/src/activity/` is the only writer; the agent manager records through one function, and a failed write is reported on stderr rather than stopping the agent. Each event has a per-session `seq` and a log-wide `pos`, both in write order. What came from an agent also has the holder event it came from (`event`; see [[docs/AGENTS|AGENTS]], "The holder"): all lines of one are written at once, and one that a crash cut short is left out when the log is read. Nothing is pruned yet.

- `GET /api/activity/sessions/:id?after=<seq>&limit=<n>`: one session's events after a sequence number.
- `GET /api/activity?after=<pos>&limit=<n>`: every session's events in the order they were written.
- Either with `latest=true` gives the last `limit` events after the cursor rather than the first, so a view can open on the newest.

Each page's `next` is the `after` for the events after it, including ones written later.

## Notifications

Alerts go out when a space becomes blocked, crashes or gets new updates (`server/src/notify/`), each with its own switch in Admin › Notifications; the updates alert is only for turns the user began. A chat whose bell is on alerts for every question, crash and reply with news, whatever the switches say, with the start of the question or reply. Nothing is sent while someone is looking at the space (the App visible and focused). Alerts go through the default notifier: Pushover, or Web Push to every device that turned push on there. Push needs HTTPS (or localhost); the service worker is `web/public/sw.js`, and a tapped alert opens its space. The settings, the Pushover keys, the push signing key and the devices are in `<config>/notifications.json` (owner-only); the API never returns the keys.

## Usage and the task manager

The bar along the bottom shows the plan's 5-hour and weekly limits, read at most once a minute from the Claude CLI's own usage request (`server/src/usage/`, no tokens spent; the command is `usage.command` in `settings.json`), or from Codex's when only it is ready. Its CPU and RAM readouts open the task manager, which lists each space's agent and terminals, the server, and other programs by name; it only shows them, and can't end any. With other hosts, a drop-down beside them picks whose numbers both show (kept per browser). Each machine reads its own, Meatspace's like any other (`server/src/system/`: `/proc` on Linux, `ps` and `vm_stat` on macOS), and it's part of `HostWork`. The server asks only the machine picked, with a short time limit for a client, puts its names on what's there (`GET /api/system?host=`, `server/src/machines/system.ts`), and says why when there are no numbers: a host without the client, one that's offline, or a client from before release 8.
