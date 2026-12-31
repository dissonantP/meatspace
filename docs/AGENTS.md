# Agents and roles

## Agents

Agents run over ACP (Agent Client Protocol), on Claude Code or Codex (see "Codex" below; the rest of this section describes Claude's). For each CLI the server starts one shared adapter process (a pinned npm dependency) the first time a session of it is created or opened; [claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) runs one Claude process per session using the local `claude` login. The holder (below) is the only code that speaks ACP with them.

- Sessions are listed in `<config>/data/sessions.json`; their history is Claude's own transcript, replayed with ACP `session/load` when a session is opened after a restart.
- A session's working folder must be at or under an allowed folder: `~/Projects` (set `MEATSPACE_PROJECTS`), the spaces folder, or one listed in Admin › General, under Allowed folders.
- A session with a permission request or question open has `waiting` (`{ kind, text }`, the oldest one and what it asks), in the sessions list and on its event stream; that's how the App shows what needs you.
- Each session's chat streams over SSE at `GET /api/agents/sessions/:id/events`; see `SessionEvent` in `shared/src/agents.ts`.
- Permission requests wait for an answer in the UI. Which tool calls ask at all is up to the agent's own permission mode and settings.
- Structured questions (Claude's AskUserQuestion, which arrives as an ACP form elicitation) wait the same way; `POST /api/agents/sessions/:id/questions/:requestId` checks the answer against the question's schema.
- New sessions start in Claude's `auto` permission mode, set explicitly over ACP rather than taken from Claude's settings (`POST /api/agents/sessions` takes an optional `mode`). A loaded session's mode and the modes it offers are on the session (`modes`) and at `GET /api/agents/sessions/:id/mode`; `PUT` there with `{ "modeId" }` switches it. The server records each session's mode and puts it back when the session is reloaded. Likewise the model: the agent's models (its ACP `model` config option) are on a loaded session (`model`), and `PUT /api/agents/sessions/:id/model` with `{ "value" }` switches it, kept over a role's model on reload. A session that can't get the mode it should start in falls back to `default` (ask first), with an error in its chat.
- A loaded session's slash commands are at `GET /api/agents/sessions/:id/commands` (and in the event stream); `POST /api/agents/sessions/:id/commands/:name` runs one as the prompt `/name args`.
- Idle sessions are put to sleep to free memory: every `checkEveryMinutes` (default 5), a loaded session whose last input (prompt, answer, mode change, cancel, or its load) is at least `sleepAfterMinutes` old (default 30), with no turn running and nothing waiting on an answer, is closed in the adapter (ACP `session/close`), which stops its Claude process. Both settings are read at startup from `<config>/settings.json`. A sleeping session (state `asleep`, kept in `sessions.json` across restarts) is still shown as it was without waking it; `POST /api/agents/sessions/:id/sleep` puts an idle one to sleep now (409 while a turn runs or an answer is waiting), `POST /api/agents/sessions/:id/wake` loads it again from its transcript, and a prompt or slash command wakes it first. Watchers get a new epoch with the replayed history.
- Agents go on while the server restarts, on every machine where something else keeps them running ("The holder" below says where). Where nothing does they end with it, and the sessions that were working are resumed from their transcripts, told what was cut off.


## Codex

A space can run on [codex-acp](https://github.com/agentclientprotocol/codex-acp), which brings its own Codex and uses only the ChatGPT login. What differs between the two CLIs is behind `server/src/agents/cli/`.

- Codex has a folder of Meatspace's own, `<config>/codex-home`, sharing only the login with `~/.codex` by a link. A session's folder is recorded as untrusted, so a repo's `.codex/config.toml` isn't loaded, and a folder that holds codex-home, or is in it, is refused.
- A session is given the user's `~/.claude/CLAUDE.md`, active output style, skills and agents, and the role's prompt. What Claude's hooks bring (the workflow list, `/<name>` instructions, the reminder after a compaction) goes on the prompt itself.
- Modes: Ask (Meatspace's own permission profile: read only in the space's folder, no network), Auto and Bypass permissions. Accept edits and Plan start in Ask, as does a role with a tool list.
- The user's agents are written as Codex agent types. Codex can't give one its own sandbox, so a trusted `PreToolUse` hook holds a limited one to its own shell, edit, web and MCP tools. Hosted web search isn't held by it. The ones Codex can't hold aren't written.

## The holder

The holder (`server/src/agents/holder/`) owns what can't be made again while an agent runs: the adapter processes, the ACP connections, the loaded sessions with the prompt each is on, the open requests and tool calls, and the events the server hasn't confirmed. The server uses agents only through its interface (`protocol.ts`): it attaches, sends commands, gets each session's events by number, and confirms them once it needs them no more. The server works one way with every machine's: it attaches when it can, takes over what's there, and cuts off what isn't there any more (`AgentManager.attachTo`, `goOn`). What differs is only where the holder runs, which decides what its agents live through:

- **On Meatspace's own machine, installed as a service:** a process of its own, the systemd service `meatspace-agents`. Agents go on while the server restarts.
- **On a machine with the client, on Linux:** the same, as `meatspace-client-agents` there, or without systemd a process the client starts whenever it doesn't answer (`client/detached.ts`). The server attaches through the client (`machines/machine-holder.ts`, `client/held-agents.ts`), so agents go on while the server or the client restarts, and through a dropped connection.
- **On a Mac with the client:** inside the client. Agents go on while the server restarts, not while the client does.
- **Inside the server,** and ending with it: on hosts reached by a plain command, as nothing of Meatspace's runs there, and where no service manager keeps a second process (development, tests, Meatspace itself on a Mac).

Until a machine is attached to, its sessions that were loaded are shown as the log has them, and offline. That can be long for one that's asleep or off. The start waits only for the holders on this machine.

- What the updates mean, and everything that differs between Claude and Codex, stays in the server.
- Unconfirmed events are only ever in the holder's memory, never on disk, as they are the chats' content.
- Every command has an id and is done once, however often it comes. A prompt or steer is logged with its id, and with the inbox entry in it, before it's sent.
- Every tool call has an id of the holder's, and stays open in it until it's answered. The server writes a call that mustn't run twice in `<config>/data/tool-calls.jsonl` (owner-only) before it does anything, and its result before that goes to the agent (`server/src/chain/tool-calls.ts`). If the same call comes again, it gets that result, or an error that nobody knows whether it was done. The file is written anew at each start and after every 10 MB, so results stay in it for a while. Which tools may simply run again is marked where they're registered.
- What an agent is told with a tool's or hook's answer (its briefing, the workflows, its task list) counts as told only once the answer was handed over.
- A normal stop takes no new tool calls or prompts and gives the running calls 30 seconds to finish. Then the server lets go of the holder's agents and ends its own.
- While no server is there, agents go on; what they ask or call waits in the holder. The next server rebuilds each session from its log, takes the events after the last one logged (`take-over.ts`), sends the prompts that never arrived and answers the calls that are open. The end of a turn is two lines in the log, before and after everyone is told, so an end that wasn't told is told again.
- A session whose tools, hooks or instructions changed with the new server is put to sleep and loaded again once it's quiet.
- The holder runs from a copy of its own, with the adapters and agent CLIs (`scripts/pack-holder.ts`), so a build never touches what's running. A change to any of these, or to Node, is a new version, which takes over at a quiet moment (`holder-update.ts`; [[docs/DEPLOY|DEPLOY]] says when): the sessions are put to sleep, the old one ends and systemd starts the new one. `scripts/pack-holder.ts sources` lists what it's built from after a build; keep what changes often out of that.
- On another machine the client installs the new version, and the server, which alone knows of wakeups and background work, says when it may take over.
- The server and the holder meet on a socket in an owner-only folder (`holder/serve.ts`, `holder/remote.ts`); one server at a time. How it's kept from others is in [[docs/SECURITY|SECURITY]]. So a server can meet a holder of an older version: `holder/versions.ts` has the `PROTOCOL` they speak and the oldest one the server still can. When what they say to each other may have changed, `versions.test.ts` fails and says what to do. It doesn't see the adapters: a new version of one runs only once the holder is replaced, so the server's code for it has to work with the one before too, or the oldest protocol is raised.

## Other machines

Agents can also run on other machines (`server/src/agents/hosts.ts`), in one of two ways.

A machine with the Meatspace client ([[docs/INSTALL|INSTALL]], "Other machines") runs the agent CLIs' adapters itself, Claude's and Codex's, as pinned by the client and with that machine's logins. A session there is told its machine's own skills and instructions, starts in no looser a mode than the machine allows, and goes on while the connection drops or Meatspace restarts ("The holder" above). They end when the machine's owner changes its loosest mode, or gives it to another Meatspace. Clients of release 8 and older run the adapters themselves and end them with each restart of the server or the client; the server still talks ACP to those (`machines/machine-agent.ts`), until `PROTOCOL` goes up. The client also reads its own transcripts and logins for the server, with the code used here: which background work ended, the running workflows and subagents, the tokens used, and when a usage limit resets. So those sessions sleep, resume after a limit and count in their spaces' usage like the ones here; without the client they don't. What the client accepts is in [[docs/SECURITY|SECURITY]].

The user can move a space from one machine to another, Meatspace's own or any with its client (`server/src/spaces/machine-move.ts`): `GET /api/spaces/:id/machine-move?host=` says what it would do, `POST` on the same path starts it, and `…/machine-move/status` says how it goes. Agents get 403 for all three. The space and session ids stay the same, so its log, inbox and tasks still fit. The files and chat are read on the machine it leaves (`spaces/move-source.ts`, which its client runs too), pass through Meatspace's machine (`machines/relay.ts`, nothing staged there unless it's one of the two) and go into a new folder on the other (one folder inside another goes once, with that, and spaces that share files move together: `spaces/move-layout.ts`); the Claude transcript's `cwd` lines are pointed at it. While it moves, nothing starts its agent and its messages wait. `<config>/data/moves.json` keeps a move under way, so one that a stop of the server cuts off is undone, or finished, at the next start.

Without the client nothing runs there but the agent: for each such machine in `hosts` of `<config>/settings.json`, the server runs that machine's `command` here the first time a session there is created or opened, and the command must start the claude-agent-acp adapter on the machine with its stdio as the command's own. ACP and the Meatspace tools (a short list unless the user gave the machine full access: see [[docs/SECURITY|SECURITY]], "Across machines") travel over that stdio, and the adapter uses the machine's own `claude` login and transcripts. For example:

```json
{
  "hosts": {
    "debian": {
      "command": [
        "ssh",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ServerAliveInterval=15",
        "debian",
        "claude-agent-acp"
      ],
      "prefix": ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "debian"],
      "roots": ["/home/you/Projects"],
      "sleepAfterMinutes": 10
    },
    "sprite": { "command": ["sprite", "exec", "-s", "my-sprite", "claude-agent-acp"], "roots": ["/home/sprite"] }
  }
}
```

- Admin › Ephemeral environments edits them while the server runs; only the user can (`/api/hosts`: list, `PUT /api/hosts/:name` with `command`, `prefix` and `roots` to add or change one, keeping its other settings, `DELETE` to remove one, refused while a space or session is on it, and `POST /api/hosts/:name/check`, which starts its adapter and finds its agent CLIs through its `prefix`). A changed command stops the machine's adapter if it's running, so its sessions reload with the new one.
- Through Meatspace agents on a machine can only send messages, and agents here can't act on a machine, except for creating agents, as far as the user's setting allows it ([[docs/SECURITY|SECURITY]]).
- Meatspace's own machine is the machine `local`, unless settings.json's `runsOn` gives it another id ([[docs/ARCHITECTURE|ARCHITECTURE]], "Which machine runs Meatspace"). Home is on it, and a new space takes its parent's host. `GET /api/agents/hosts` lists the machines; `POST /api/agents/sessions` takes an optional `host`, and `cwd` is then a folder on that machine, which must be at or under one of its `roots`. Its files can't be seen from here, so it's checked by its normalized path only (no `..` out of a root, but a symlink on the machine isn't followed); it never goes through a shell.
- Sessions record their `host` and are resumed there.
- `sleepAfterMinutes` on a machine overrides the top-level one for its sessions.
- If the command fails to start (the machine is offline), creating or waking a session there fails with 502 and says so; the next try starts it again. If the connection drops, that machine's sessions are dead, like an adapter crash, and reload on reopen. Other machines aren't affected.
- Keep the command from ever prompting (`BatchMode=yes`) and set timeouts, so a machine that's down fails fast and a dropped connection is noticed; a command that hangs instead of exiting (any command, `sprite exec` too) leaves that machine's requests waiting. A session whose machine is removed from settings can't be opened (404 "no machine").
- A machine's `prefix` runs any other command there (`sprite exec -s my-sprite` for a Sprite), for features that reach its files, such as the folder browser; a machine without one refuses them. Each operation is one call of `<prefix...> sh` with a fixed script on stdin and the paths in it quoted, so nothing is parsed by a shell on the way; there's no helper on the machine. The advice above (never prompt, set timeouts) goes for it too.
- The folder browser: `GET /api/agents/hosts/:host/folders` gives the machine's `roots`; with `?path=` (absolute), that folder's real `path`, the real `root` it's in and its subfolders' real paths in name order, hidden ones and symlinks left out. A path that isn't a folder at or under a root (through `..` or a symlink too) gets 400, without saying which; an unknown machine 404; a machine that can't be reached 502.
- Each machine's adapter reaches only the sessions on that host.
- A machine is online while either CLI's adapter runs there. Meatspace reaches it with the CLI new spaces there start on, else the other.
- Agent CLIs (`server/src/agents/clis.ts`): `GET /api/agent-clis` runs each supported CLI's own version and login-status commands on this machine and says whether it's ready, not logged in or not found.


## Roles

Roles are agent templates: the user's Claude agents, one file each at `~/.claude/agents/<id>.md` (the Claude folder is `MEATSPACE_CLAUDE_DIR`), in a superset of Claude Code's subagent format: YAML frontmatter (`name`, `description`, `model`, `permissionMode`, `tools` as a list or a comma-separated string, and any other fields, which are kept) and the prompt as the body. Hand edits show up at once. Which role is the default is Meatspace's own setting, `defaultRole` in `<config>/settings.json`.

Roles used to live in `<config>/agents/`. At startup, any left there move to the Claude agents folder; one whose name a Claude agent already has stays where it is, and the server logs the clash. A test or second server should set `MEATSPACE_CLAUDE_DIR` to a folder of its own, so its roles stay out of the real `~/.claude/agents`.

- `GET/POST /api/roles` and `GET/PUT/DELETE /api/roles/:id`; see `shared/src/roles.ts`. Every role has a `version` (also its ETag); `PUT` and `DELETE` need it as `If-Match` and get 412 if the file changed since. `POST` never overwrites (409). Files that don't parse are listed with their `error`.
- `PUT /api/roles/:id/default` makes a role the default; it's listed with `default: true`. Deleting the default role leaves no default.
- `POST /api/agents/sessions` with `role` starts the session as that role: Claude Code's main-thread agent (like `claude --agent`) with the role's prompt and tools, and its model set through the session's `model` option. The session records the role's id and version, and keeps the role's settings from then on, so editing the role doesn't change it.
- Every agent session, on any host, has `MEATSPACE=1` in its environment (passed to the adapter with the session), so a CLAUDE.md or skill can tell it runs inside Meatspace and use Meatspace's tools instead of a terminal multiplexer's.
