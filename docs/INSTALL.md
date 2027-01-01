# Installing Meatspace

Meatspace is a web server you run on your own machine. It starts Claude Code sessions for you and shows them in a browser. These steps take a fresh Linux machine or Mac to a running install.

What to know first:

- Anyone with the password gets shell and agent access to the machine. Keep it off the public internet (see [Reaching it from other devices](#reaching-it-from-other-devices)).
- It keeps its state in `./config` (`~/.config/meatspace` when installed as a service) and reads and edits Claude's folder (`~/.claude`: roles, `CLAUDE.md`, skills).
- The optional service install adds two user services (`meatspace`, `meatspace-agents`) and enables lingering.

## Prerequisites

- **Node 24 or newer**, with npm. Check with `node -v`.
- **git**.
- **Claude Code** (the `claude` command on your `PATH`), logged in to a Claude subscription. Check with `claude auth status`; if it says you're not logged in, run `claude` once and sign in. Meatspace uses that login for every agent and never calls the Claude API itself. It can also be on [another machine](#background-work) instead of this one.
- **Linux or macOS.** Windows isn't supported.

Optional: herdr-core (`hc`, a separate program) holds the shells behind the Terminals tab. Without it everything else works and Terminals doesn't. Install it with `curl -fsSL https://releases.herdr.dev/core/install.sh | sh` ([herdr-core](https://github.com/herdrdev/herdr-core)). The server starts it (`hc server start`, from `~/.local/bin` or the `PATH`) whenever Terminals need it, and the Terminals tab says why if it can't. With `MEATSPACE_HC_SOCKET` set, for a socket that isn't in the default place, running it is up to you.

## Install and run

```
git clone https://github.com/dissonantP/meatspace.git meatspace
cd meatspace
OPENUI_TELEMETRY_DISABLED=1 npm ci
npm run build
npm start
```

`npm start` prints a one-time link like `http://127.0.0.1:8095/?setup=<token>`. Open that link in a browser on the same machine; it's the only way into first run. First run:

1. Set the login password (8 characters or more).
2. It checks that Claude Code is installed and logged in (Codex is checked too, and optional). With neither here, add another machine that has one and pick it for [background work](#background-work).
3. Pick the folder spaces live in.

After that, log in at `http://127.0.0.1:8095` with the password. On a remote or headless machine, forward the port first (`ssh -L 8095:127.0.0.1:8095 host`) or use Tailscale (below). If you miss the link, stop the server and start it again while no password is set, and it prints a new one. To set or reset the password from a terminal instead: `npm run set-password`.

State lives in `./config` (the settings, the password hash, spaces, session logs). Set `MEATSPACE_CONFIG` to put it elsewhere, and keep it private: it holds the password hash and the session secret.

### Settings you may want

All are environment variables of the server. For the service, [install.sh](#linux-systemd) takes the address, state folder and projects folder; set others with `systemctl --user edit meatspace` (`Environment=NAME=value` under `[Service]`), then `systemctl --user restart meatspace`.

- `MEATSPACE_ADDR`: `host:port` to listen on. Default `127.0.0.1:8095`.
- `MEATSPACE_CONFIG`: the state folder. Default `./config`.
- `MEATSPACE_PROJECTS`: an extra folder agent sessions may work in, besides the spaces folder you pick at first run. Default `~/Projects`.
- `MEATSPACE_CLAUDE_DIR`: Claude's folder, where roles (`agents/`), `CLAUDE.md` and skills are read and edited. Default `~/.claude`.

## Reaching it from other devices

Keep it on localhost, and expose it only through something private. The simplest is [Tailscale](https://tailscale.com): `tailscale serve --bg 8095` serves it on your tailnet over HTTPS. Don't bind it to `0.0.0.0` or put it on the internet: one password is the only login, and it gives shell and agent access to the machine.

### Behind a reverse proxy

A proxy on the same machine needs no setting: point it at `http://127.0.0.1:8095` and have it serve HTTPS with a certificate. A proxy on another machine, or in a Docker network of its own, needs an address it can reach. Listen on that one and serve only the proxy (Linux service; elsewhere set `MEATSPACE_ADDR` and `MEATSPACE_ALLOWED_SOURCE`):

```
MEATSPACE_HOST=192.0.2.10 MEATSPACE_ALLOWED_SOURCE=192.0.2.20 ./install.sh apply
```

Here `192.0.2.10` is this machine's address as the proxy reaches it, and `192.0.2.20` the address the proxy connects from; every other peer is dropped, a browser on this machine included. A firewall may have to let the proxy in. If the address only appears after boot, as a Docker bridge's can, set the sysctl `net.ipv4.ip_nonlocal_bind=1`, or the service gives up before it's there.

## Running it as a service

### Linux (systemd)

`./install.sh` installs this checkout as systemd user services. After cloning, this is enough (it installs dependencies and builds too); if `npm start` is running, stop it first:

```
./install.sh apply
```

It builds, makes the config folder private, asks for a login password if none is set, writes `meatspace.service` (the server) and `meatspace-agents.service` (what runs the agents) to `~/.config/systemd/user`, puts a copy of the latter's program in `~/.local/share/meatspace-agents`, enables and starts both, and enables lingering so they survive logouts and reboots. Log in at `http://127.0.0.1:8095`.

With nothing set, the service:

- listens on `127.0.0.1:8095`, this machine only;
- keeps its state in `~/.config/meatspace` (or in the checkout's `./config`, if you already set a password there);
- lets agents work in `~/Projects`, besides the spaces folder.

To choose otherwise, set any of `MEATSPACE_HOST`, `MEATSPACE_PORT`, `MEATSPACE_ALLOWED_SOURCE` (the only peer served), `MEATSPACE_CONFIG`, `MEATSPACE_PROJECTS` or `MEATSPACE_NODE` when you run it, at first or later:

```
MEATSPACE_PORT=9000 ./install.sh apply
```

The installed service keeps them, so you set one again only to change it. Set `MEATSPACE_ALLOWED_SOURCE` or `MEATSPACE_NODE` to `none` to remove it. Values can't contain spaces, quotes, `%`, `&`, `|` or backslashes. Changing `MEATSPACE_CONFIG` doesn't move the files. `./install.sh steps` lists the steps and `./install.sh show <step>` prints what one runs.

The service looks for `node` in `MEATSPACE_NODE`, then nvm's default version, then `PATH`, and adds `~/.local/bin` to the agents' `PATH`. If `claude` is installed somewhere else, put its folder on the service's `PATH` (or symlink it into `~/.local/bin`).

### macOS

There's no installer for macOS. Run it under launchd. Save this as `~/Library/LaunchAgents/meatspace.plist` with your paths (`launchd` has no `PATH`, so give it one that includes `node` and `claude`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>meatspace</string>
  <key>WorkingDirectory</key><string>/Users/you/meatspace</string>
  <key>ProgramArguments</key><array><string>/opt/homebrew/bin/node</string><string>server/dist/main.js</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/Users/you/.local/bin:/usr/bin:/bin</string>
    <key>MEATSPACE_CONFIG</key><string>/Users/you/.config/meatspace</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/meatspace.log</string>
  <key>StandardErrorPath</key><string>/tmp/meatspace.log</string>
</dict></plist>
```

Then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/meatspace.plist`. The setup link is in `/tmp/meatspace.log`. On macOS the CPU and RAM readouts in the bottom bar read `ps` and `vm_stat`, which hasn't been tried on a real Mac.

## Updating

Meatspace looks once a day whether the branch it was cloned from has something newer, with a plain `git fetch` from its own remote (it sends nothing about you or your install; turn it off in Admin › Overview). Admin › Overview shows the version that runs, its date and whether there's a newer one, with Check now. New versions can come several times a day, so it only brings one up (the icon at the top and a pop-up) once the one running is a week old.

### The Update button

On the Linux service from `install.sh`, press Update there. It builds the new version beside the running one, waits up to 5 minutes for working agents, then restarts, and the page comes back by itself. If the build fails, the running version stays; if the new one doesn't come up, the old one is put back, and either way Admin says why. What a new version has already changed in your data isn't undone. It refuses a checkout with local changes (untracked files that git doesn't ignore count), commits of its own, or another branch. The log is `<config>/update/log`.

An install from before the button gets it by updating once by hand, as below.

### By hand

A Linux service from `install.sh`, which keeps its settings:

```
git pull --ff-only
./install.sh apply build
./install.sh apply service
```

Agents keep running, on this machine in `meatspace-agents.service`, unless the update changes what runs them: then they end and are resumed.

Everywhere else:

```
git pull --ff-only
OPENUI_TELEMETRY_DISABLED=1 npm ci
npm run build
```

then restart (`launchctl kickstart -k gui/$(id -u)/meatspace`, or stop and rerun `npm start`). That ends the agents, and a session you reopen afterwards resumes from its transcript.

Don't use `./deploy.sh`: it's for developing Meatspace itself, and commits and pushes to the repo. An install it has run on gets no Update button, so that it's never updated past the script's checks; if you ran it by mistake, delete `<config>/deploy.lock` to get the button.

## Conversation mode (optional)

Talking to an agent and hearing its replies (the headphones button by the message box) needs speech recognition on the machine that runs Meatspace:

```sh
scripts/install-speech.sh
```

It takes about 700 MB of disk, and about 1 GB of memory while you're using it (freed ten minutes after). No root, no restart, and no audio leaves the machine. English only. Replies are read aloud by the browser's own on-device voice. The microphone needs HTTPS (or `localhost`); a proxy must not send a `Permissions-Policy` that blocks `microphone` or `screen-wake-lock`, and a page embedding the chat (`?embed=1`) from another origin needs `allow="microphone; screen-wake-lock"` on its frame, and its address on the list in Admin › General, "Websites that may embed Meatspace".

## Other machines (optional)

Spaces can live on other machines too: their agents, files, terminals and Sites. Each one runs the Meatspace client in the background, and Meatspace connects to it over SSH, or any other command that runs commands there. So Meatspace has to be able to reach the machine; the machine never connects to Meatspace.

You need, on Linux or a Mac:

- SSH from Meatspace's machine to the other one with a key, as the account Meatspace runs as. Connect once by hand (`ssh myhost`) so its host key is known, as Meatspace never answers a question.
- On the other machine `curl`, `tar`, `base64` and about 1 GB of disk. The client brings its own Node, Claude Code and Codex, and uses your own ones if they're on your `PATH`.

Then:

1. In Admin › Ephemeral environments, under Other machines, choose Add machine. Give the machine a name, keep Meatspace client, and enter the command that runs others on it, e.g. `ssh myhost`.
2. Enter the folders its spaces may use; those have to be there already. Allow the folders with your projects rather than your whole home folder.
3. Run the command it shows on Meatspace's own machine, as the account Meatspace runs as. It installs the client on the other one, as the account you connect to and not as root. The page says Connected once it is.
4. Claude there uses the account of Meatspace's machine, with no login ([below](#claude-accounts)). For Codex, or to keep the machine on a Claude account of its own, log in there: run `codex` or `claude` on the machine, or make a space on it and use Log in. If you had neither, the client's own are in `~/.local/share/meatspace-client/current/bin`.
5. In the machine's dialog there, choose what its agents can do. A new machine starts at Replies only.

The choices are:

- **Isolated:** its agents can't send other agents anything, not even replies.
- **Replies only:** its agents can only answer agents that message them first.
- **Chat only:** its agents can message any agent, and use Meatspace's API only for their own space and those under it. Other agents are told not to use it, run commands or change files for them, but that's an attempt, not a firewall.
- **Full access:** its agents can do everything an agent on Meatspace's machine can, including running commands there. If this machine is hacked, so is that one.

At every level, a space's agent can manage its own space, and those under it on the same machine: their schedules, settings, docs and Site ([Security](SECURITY.md#an-agents-own-space)).

You can chat with the agents on a machine at any level, and only you can change it. Agents on the main machine (the one running Meatspace) can create agents on your other machines, unless you turn that off in Admin › Ephemeral environments, under Other machines. [Security](SECURITY.md#across-machines) has the details.

The client runs as a service of that account (systemd's user services, or a launch agent on a Mac). On Linux it says so if it can only run while you're logged in, with the command that changes that; on a Mac it runs while you're logged in at its screen.

A Linux without systemd, such as a container or a VM with another init, works too, with the same steps. The client then runs as processes of that account with nothing to start them at boot: Meatspace starts it when it connects, if it isn't running. So it, and its Sites, are down from a restart of the machine until Meatspace reaches it. If you have something that keeps programs running there, it can run `~/.local/bin/meatspace-client run --agents-apart`, with the same account and `HOME`; take that out before uninstalling. Whatever runs commands on the machine for Meatspace has to leave the processes they start running once they end.

To update it, press Update in the machine's dialog in Admin › Ephemeral environments when there's an update. Meatspace then runs the installer there through the machine's command, so it has to get in without asking for anything. If it can't, run the command under Update by hand yourself. Update Meatspace itself first. On Linux, agents there keep running; if the update changes what runs them, that takes over once none is busy. On a Mac, and in the update from a release before 9, they end and are resumed.

On that machine, `meatspace-client` (in `~/.local/bin`) has the rest:

- `meatspace-client status`: whether it's connected, and what it allows.
- `meatspace-client folders <folder>...`: a new list of folders spaces may use. `meatspace-client terminals off` allows no terminals, and no scheduled commands.
- `meatspace-client claude-accounts on|off`: whether Meatspace chooses the Claude account here ([below](#claude-accounts)). The command that Admin › Ephemeral environments shows for a new machine turns it on. `off` puts the machine's own login back.
- `meatspace-client loosest-mode ask`: the loosest permission mode agents there can be put in: `ask`, `accept-edits`, `auto` (as it is at first) or `bypass`. Below `bypass` there's no "always allow" on that machine: an approval counts once. [Security](SECURITY.md#the-meatspace-client) says what that protects against.
- `meatspace-client sites-listen <address>:<port>`: where the client serves its spaces' Sites, for the machine's web server ([below](#sites-on-the-machine)).
- `meatspace-client shared-instructions on` and `shared-code on`: see [below](#shared-instructions).
- `meatspace-client forget`: lets another Meatspace use it. It belongs to the first one that connects, which can't have it back for ten minutes after this. Delete the machine in the old one's Admin.
- `meatspace-client uninstall`: takes it off the machine. Your folders stay. Then delete the machine in Admin › Ephemeral environments.

Its log is `journalctl --user -u meatspace-client` (`-u meatspace-client-agents` for what runs the agents), or `~/Library/Logs/meatspace-client.log` on a Mac. Without systemd they're `client.log` and `agents.log` in `~/.config/meatspace-client`.

### A machine that can sleep

Some machines suspend while nothing is connected to them. For one of those, turn on It can sleep in the machine's dialog. Meatspace then disconnects when there's no work there, and connects again when there is: a message to an agent there, a schedule, opening a terminal or its files. Lists and usage readings don't wake it. It stays connected while an agent is at work, waits for your answer or has planned to wake itself, and while it has a terminal open.

- If connecting doesn't wake your machine (a stopped VM, say), give a wake command: it runs on Meatspace's machine before connecting. A sleep command, also optional, runs there after disconnecting. Both are run without a shell, with up to two minutes each.
- A timer inside a suspended machine doesn't fire, and what a Site there sends to agents waits until Meatspace next connects. A Site there can only be opened if your machine wakes for that, or while Meatspace is connected.
- It takes an up-to-date client that runs the agents apart from itself, as every current one does.

### Ephemeral environments

Machines that Meatspace makes and deletes itself, from any vendor with commands for that. In Admin › Ephemeral environments, under Types, choose Add type, with a name of your own and three commands. They run on Meatspace's machine, without a shell, and `{name}` is the name Meatspace picks for each environment:

- **Create:** makes the machine, and returns once commands can run on it.
- **Command to reach it:** as for any machine above. Meatspace adds `sh` to it.
- **Delete:** removes the machine, without asking anything.

Also set what each one gets: its folders (made there), what its agents can do, whether it's lent the Claude login of Meatspace's machine (off at first), and whether it can sleep. Then, in New space, choose New *your type* as the Machine. The space shows each step: create, installing the client, connecting. If one fails it shows what the command said, with Try again and Delete.

The machine needs what any machine above needs, and an account that isn't root. A command that fails is run again only when you say so.

For example, with [Sprites](https://sprites.dev), once its `sprite` command is logged in on Meatspace's machine (use its full path if Meatspace doesn't find it):

```
Create:            sprite create --skip-console {name}
Command to reach:  sprite exec -s {name} --no-port-forward --
Delete:            sprite destroy --force -s {name}
```

with It can sleep on.

With SSH as the command to reach it, a new machine's host key is unknown, and Meatspace won't connect to it (it keeps `StrictHostKeyChecking=yes`). So your create command has to add the key to `known_hosts`, from the vendor's API, say. If the address doesn't follow from the name, make the command to reach it a script of your own that looks it up: `my-connect {name}`.

A vendor bills for what exists. Admin › Ephemeral environments lists every environment Meatspace made, also one whose space is gone. Deleting a space offers to delete its environment too, and lists git repos there with work that isn't pushed; an agent that deletes a space leaves the environment. If you removed one at the vendor yourself, its Delete fails, and "forget it" takes it off the list.

### Background work

Summaries, briefings, space descriptions, daily goals and telling whether a space needs you are written by an agent CLI on Meatspace's machine. Admin › Summaries & background work moves that to a machine with the client and Full access, on that machine's login and plan.

- That machine is given your chats from every machine, to write from.
- While it's offline, logged out or its client is too old, nothing is written, here or anywhere else, and Admin says why. Summaries catch up from the logs; a briefing sent meanwhile has its facts only.

### Claude accounts

In Admin › Accounts & defaults you log in to each Claude account once, on Meatspace's machine, and Switch moves the other machines along with it. Agents that are open go on, on the new account. A machine that's offline changes when it connects again.

- Other machines get a login that lasts some hours, and Meatspace sends the next one in time. If Meatspace's machine is off for longer than that, Claude on the others has no login until it's back.
- To keep a machine on an account of its own, open Other machines there and turn it off. It gets back the login it had before, if any.
- If Meatspace's machine isn't logged in, each machine keeps its own login.
- It takes a Claude subscription. A machine that uses an API key stays on that, and a Mac stays on its own login. If Meatspace's own machine is a Mac, every machine does.
- A machine whose client is from before this needs one update, with the command in Admin › Ephemeral environments.

What it lets Meatspace do there is in [Security](SECURITY.md#claude-accounts).

### Move a space there

In a space's settings, choose the other one as its Machine, then "Move files and chat". It works from any machine to any other. It says first what's in the way and what will be different there. The chat goes on on the other machine by itself, and the files go into a new folder there: the old copy stays as it was, for you to delete. Spaces whose folders are the same or inside one another move together, and share the one copy. If a move fails, the space goes on where it was. A machine other than Meatspace's needs an up-to-date client to be moved from, and both ends an SSH key that isn't limited to the client.

Programs, logins, MCP servers and hooks you set up outside the folder don't come along. A Codex space starts a new conversation there, with a summary of the old one.

The files are copied over the same SSH command, so the key has to be allowed to run commands there, not just the client ([below](#limit-the-ssh-key-optional)).

### Link to a Meatspace there

Both Meatspaces need to run this version, installed with `install.sh` (it writes `~/.meatspace/link`, which an SSH login runs to reach Meatspace). One machine has to be able to `ssh` into the other without a password.

1. On that machine, connect to the other with `ssh` once, so its host key is known.
2. In Admin › Links there, Add link, with the other's SSH address (`user@host`). It shows a code.
3. On the other, Admin › Links shows the request. Check the code, then Approve: it writes the line into `~/.ssh/authorized_keys`, and removing the link takes it out.
4. In each link's settings, choose what the other side gets. At first it gets nothing.

Where asking can't get through, or the command isn't `ssh` (Add link › Other ways), do it by hand: copy the key the link shows, on the other choose "Use a key from the other Meatspace", and append the line it shows to `~/.ssh/authorized_keys` of the account Meatspace runs as. The whole line: without its start the key could do anything that account can.

The line holds where this install is. After moving it, remove the link and add it again.

A machine you've already added that runs a Meatspace of its own by the same account is linked to it too, through the client ([Security](SECURITY.md#linked-meatspaces)):

- Both need this version or the one before, and the one on the machine has to be running. Adding it doesn't switch its Claude login. If its client was already on the shared account, it stays there until you turn it off under Other machines in Admin › Agent CLIs, or run `meatspace-client claude-accounts off` there.
- The client finds it by its service's `MEATSPACE_CONFIG`, else `~/.config/meatspace`. Elsewhere, or in a container that keeps its config folder on the machine, run `~/.local/bin/meatspace-client meatspace <config folder>` there. `meatspace-client status` says whether it can be linked to.
- `meatspace-client meatspace <config folder>` also leaves Claude there on its own login.
- The link socket is only its owner's, so the client has to run as the same user. Where a container runs the Meatspace as another one, or its socket can't be reached from outside it, run the client in the container too.
- One Meatspace is linked to it this way at a time. A second is refused until the first hasn't asked for two minutes.
- `meatspace-client meatspace-link off` on the machine stops it.

#### Open its Sites

The Sites of a linked Meatspace's spaces (those on its own machine) open in your App once it gives yours Full access. They're served by that Meatspace, so your browser has to reach it over https.

1. Sign in to that Meatspace over https once. It takes the address from your browser and tells the links it gives Full access, so there's nothing to type. One already signed in takes it from its next use; if you reach it at several addresses, sign in at the one to use. To use another one, enter it in Admin › Links, on the link to it, under "Address for … Sites": https and the host, no path, such as `https://meatspace.example.com`.
2. A login proxy in front of that Meatspace has to let the paths starting `/linked-site/` through without its sign-in, and leave their `Content-Security-Policy` header as it is. Such a page is kept apart from everything else, so your browser sends no login with what it asks for. **The key in the address is then the protection**, as for [a Site on a machine](#sites-on-the-machine): a proxy's access log shows it.

As there, the address should be outside the domain of any login cookie you use in front of your own Meatspace: if the one it says is inside it, type one that isn't.

### Take from a linked Meatspace

Each side picks what the other may take, in the link's settings, under What it can take: its instructions, skills, roles, output styles, hooks and workflows, one by one, and its Claude login. The other side takes what it wants on its page for the link, in Admin › Links. What it takes follows the source until it's changed there. [Security](SECURITY.md#taking-from-a-link) says what that trusts.

To give a machine that has the client a Meatspace of its own, beside the client:

1. There, turn off what the client takes: `meatspace-client shared-instructions off` and `meatspace-client claude-accounts off`. What was already sent stays.
2. Install Meatspace there ([above](#install-and-run)), by the same account. If its config folder isn't the usual one and it isn't the service from `install.sh`, tell the client where it is, so it keeps the old one out: `meatspace-client meatspace <config folder>`.
3. Make a link of its own between the two, as above.
4. On the old one, tick what the new one can take, and the login. On the new one, take them on the link's page in Admin › Links.

### Shared instructions

A machine can have the same instructions, skills, roles and output styles as Meatspace's: `CLAUDE.md`, `rules`, `skills`, `agents` and `output-styles` from the Claude folder. Which output style is active stays each machine's own setting. Settings, permission rules and the hooks in `settings.json` aren't shared. Read [what that trusts Meatspace with](SECURITY.md#shared-instructions), then run on that machine:

```
~/.local/bin/meatspace-client shared-instructions on
```

Changes on Meatspace's machine then reach it within a minute, or when it next connects. A file that was changed on the machine, or was already there and differs, is kept; Admin lists these (Overview, Instructions & skills, the machine's page), where you can see how each differs from the shared one, have an agent read that, and choose between them. So while sharing is on, Meatspace can also read the machine's own files at the shared paths. `shared-instructions take` replaces all of them with the shared ones (copies go to the client's folder), `off` stops the updates, and `remove` also deletes what was written. If `~/.claude` there is a git repo, the shared files show as changes, so stop updating it with git.

In Admin › Instructions each machine also has instructions of its own, added on top and never copied elsewhere.

On a machine's page, in Admin › Ephemeral environments, you untick what it shouldn't get. In Admin › Instructions & skills, "What needs your OK" says what waits for your approval before it's copied: hooks and workflows (the default), everything, or nothing.

#### Hooks and workflows

These run code, so a machine takes them only after a second command there:

```
~/.local/bin/meatspace-client shared-code on
```

`shared-code off` removes what it wrote. A new or changed hook or workflow waits on the Admin Overview (an icon appears at the top right) until you approve it. Read [what that does and doesn't protect against](SECURITY.md#shared-instructions) first.

A hook in `settings.json` isn't copied: Admin › Instructions & skills lists those under Hooks in your settings file, and Move it puts one into a folder that's copied.

Saved workflows are the scripts in `~/.claude/workflows`. A shared hook is a folder of its own, a Claude Code plugin, on Meatspace's machine:

```
~/.claude/skills/<name>/.claude-plugin/plugin.json   {"name": "<name>"}
~/.claude/skills/<name>/hooks/hooks.json             command hooks, their files named with ${CLAUDE_PLUGIN_ROOT}
~/.claude/skills/<name>/scripts/                     their scripts; scripts/test, if there, checks the hook on each machine
```

### Sites on the machine

The client serves the Sites of the spaces there itself, and your browser opens them on that machine directly. For that the machine needs a web server with https and an address your browser can reach, such as `sites.example.com`. One address does for all its spaces.

1. Have the web server pass everything at that address on to `http://127.0.0.1:8466`, with its path as it is. In Traefik, in a file of its dynamic configuration:

   ```yaml
   http:
     routers:
       meatspace-sites:
         rule: Host(`sites.example.com`)
         entryPoints: [websecure]
         service: meatspace-sites
         tls: {}
     services:
       meatspace-sites:
         loadBalancer:
           servers:
             - url: http://127.0.0.1:8466
   ```

2. Enter `https://sites.example.com` in Admin › Ephemeral environments, on that machine, as the address of its Sites.

The client checks each request itself, by a key in the address, so the web server needs no login for it. A login of its own there works too if it lets your browser through in a frame.

Pick an address outside the domain of any login cookie you use, that of a login proxy in front of Meatspace above all. If that proxy's cookie is for `example.com`, the browser sends it to `sites.example.com` as well, and the other machine could use it. Another domain than Meatspace's own is best, as to the browser everything under one domain is the same site.

If the web server runs in Docker, `127.0.0.1` is its own container. With Docker Desktop, use `http://host.docker.internal:8466` in the rule. On Linux, have the client listen at the address the machine has in the web server's Docker network, and use that in the rule too:

```
docker network inspect <network> --format '{{(index .IPAM.Config 0).Gateway}}'
~/.local/bin/meatspace-client sites-listen 172.18.0.1:8466
```

A firewall on the machine may have to let the container in. Anything that can reach that address can then talk to the client, other containers included, and the key in a Site's address is what keeps them out ([Security](SECURITY.md#the-meatspace-client)). So choose the narrowest address that works; the client refuses to listen on all of them.

### Limit the SSH key (optional)

Give Meatspace a key of its own for the machine, and put this in front of it in that machine's `~/.ssh/authorized_keys`, on the same line:

```
command="~/.local/bin/meatspace-client attach",restrict ssh-ed25519 AAAA…
```

The key then opens the client and nothing else, so what the machine allows holds for everything done with that key. That's only worth something with `meatspace-client terminals off`, as a terminal (or a scheduled command, which that refuses too) can run anything. Install the client first, and use another key to update it. Spaces can't be moved to the machine with a key like this.

### Over SSH instead

A machine can also be reached over SSH, or any command that gives a shell on it. It then runs only Claude, and has no Sites. On it, install Node and Claude Code, log in to `claude`, and run `npm i -g @agentclientprotocol/claude-agent-acp`. Then add the machine and choose Plain SSH, with:

- a command that starts the adapter there, e.g. `ssh -T -o BatchMode=yes -o ConnectTimeout=10 myhost claude-agent-acp`.
- a prefix that runs other commands there, e.g. `ssh -T -o BatchMode=yes -o ConnectTimeout=10 myhost`. It's used for the folder browser and terminals.
- roots: the folders there sessions may work in.

Use key-based SSH, since the command must never prompt. Then use the machine's Check button. The same can be written by hand in `hosts` of `<config>/settings.json`; [Agents and roles](AGENTS.md) shows an example.

To move such a machine to the client, open it in Admin › Ephemeral environments, pick Meatspace client under How it connects, check the command that reaches it, and choose Save. Then run the command the same dialog shows, as in step 3 above; its spaces stop working until then. To move back, pick Plain SSH, fill in its command and Save. The machine keeps its name, so its spaces and their sessions stay.

## Troubleshooting

- **The page loads but every request is dropped:** `MEATSPACE_ALLOWED_SOURCE` is set to an address your browser doesn't connect from.
- **First run says an agent CLI isn't ready:** `claude --version` and `claude auth status` must work in the environment the server runs in; under a service that has a smaller `PATH` than your shell.
- **Terminals tab errors:** it says whether herdr-core is missing or didn't start. With `MEATSPACE_HC_SOCKET` set, check that it's running at that socket.
- **A Site on another machine doesn't show:** `meatspace-client status` there says where the client serves its Sites. Once a space there has one, `curl https://sites.example.com` has to answer "There's no Site at this address"; anything else comes from the web server or on the way to it.
- **A machine doesn't connect:** Admin › Ephemeral environments says why. The same by hand, as the account Meatspace runs as: `ssh -o BatchMode=yes myhost '~/.local/bin/meatspace-client status'` has to answer without asking anything.
