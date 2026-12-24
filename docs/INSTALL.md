# Installing Meatspace

Meatspace is a web server you run on your own machine. It starts Claude Code sessions for you and shows them in a browser. These steps take a fresh Linux machine or Mac to a running install.

What to know first:

- Anyone with the password gets shell and agent access to the machine. Keep it off the public internet (see [Reaching it from other devices](#reaching-it-from-other-devices)).
- It keeps its state in `./config` and reads and edits Claude's folder (`~/.claude`: roles, `CLAUDE.md`, skills).
- The optional service install adds a user service and enables lingering.

## Prerequisites

- **Node 24 or newer**, with npm. Check with `node -v`.
- **git**.
- **Claude Code** (the `claude` command on your `PATH`), logged in to a Claude subscription. Check with `claude auth status`; if it says you're not logged in, run `claude` once and sign in. Meatspace uses that login for every agent and never calls the Claude API itself.
- **Linux or macOS.** Windows isn't supported.

Optional: herdr-core (`hc`, a separate program) holds the shells behind the Terminals tab. Without it everything else works and Terminals doesn't. The server connects to an `hc` that is already running (set `MEATSPACE_HC_SOCKET` if its socket isn't in the default place); the server tries `hc server start` at launch (deploy/run.sh), and the Terminals tab says so when it is down.

## Install and run

```
git clone https://github.com/dissonantP/meatspace.git meatspace
cd meatspace
npm ci
npm run build
npm start
```

`npm start` prints a one-time link like `http://127.0.0.1:8095/?setup=<token>`. Open that link in a browser on the same machine; it's the only way into first run. First run:

1. Set the login password (8 characters or more).
2. It checks that Claude Code is installed and logged in (Codex is checked too, and optional).
3. Pick the folder spaces live in.

After that, log in at `http://127.0.0.1:8095` with the password. On a remote or headless machine, forward the port first (`ssh -L 8095:127.0.0.1:8095 host`) or use Tailscale (below). If you miss the link, stop the server and start it again while no password is set, and it prints a new one. To set or reset the password from a terminal instead: `npm run set-password`.

State lives in `./config` (the settings, the password hash, spaces, session logs). Set `MEATSPACE_CONFIG` to put it elsewhere, and keep it private: it holds the password hash and the session secret.

### Settings you may want

All are environment variables:

- `MEATSPACE_ADDR`: `host:port` to listen on. Default `127.0.0.1:8095`.
- `MEATSPACE_CONFIG`: the state folder. Default `./config`.
- `MEATSPACE_PROJECTS`: an extra folder agent sessions may work in, besides the spaces folder you pick at first run. Default `~/Desktop/Projects`.
- `MEATSPACE_CLAUDE_DIR`: Claude's folder, where roles (`agents/`), `CLAUDE.md` and skills are read and edited. Default `~/.claude`.

## Reaching it from other devices

Keep it on localhost, and expose it only through something private. The simplest is [Tailscale](https://tailscale.com): `tailscale serve --bg 8095` serves it on your tailnet over HTTPS. Don't bind it to `0.0.0.0` or put it on the internet: one password is the only login, and it gives shell and agent access to the machine.

## Running it as a service

### Linux (systemd)

`./install.sh` installs a systemd user service. It's written for the author's Raspberry Pi, where it sits behind a private reverse proxy on a Docker bridge. These defaults are Pi-specific and need overriding on any other machine:

- `MEATSPACE_HOST` defaults to `10.200.252.1`, an address that only exists on that Pi.
- `MEATSPACE_ALLOWED_SOURCE` defaults to `10.200.252.2` and makes the server drop every other peer, which locks you out unless it's the address your browser or proxy connects from. On one machine that's `127.0.0.1`.
- `MEATSPACE_CONFIG` defaults to a folder under `~/Desktop/services-directory`.

So, on a normal machine (this skips the `password` step, which prompts, and `bind`, which checks the Pi's address; use the setup link instead):

```
export MEATSPACE_HOST=127.0.0.1 MEATSPACE_ALLOWED_SOURCE=127.0.0.1 MEATSPACE_CONFIG=$HOME/.config/meatspace
./install.sh apply build
./install.sh apply config
./install.sh apply service
./install.sh apply smoke
```

This builds, makes the config folder private, writes `~/.config/systemd/user/meatspace.service` for this checkout, enables and starts it, and enables lingering so it survives logouts and reboots. The setup link is in the log: `journalctl --user -u meatspace | grep setup=`.

The variables are read when you run `install.sh`, not by the running service. To change one later, export it and run `./install.sh apply service` again. `./install.sh steps` lists the steps and `./install.sh show <step>` prints what one runs.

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

Then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/meatspace.plist`. The setup link is in `/tmp/meatspace.log`. The CPU and RAM readouts in the bottom bar read Linux's `/proc` and don't work on macOS.

## Updating

```
git pull --ff-only
npm ci
npm run build
```

then restart (`systemctl --user restart meatspace`, `launchctl kickstart -k gui/$(id -u)/meatspace`, or stop and rerun `npm start`). A restart kills running agents; a session you reopen afterwards resumes from its transcript.

Don't use `./deploy.sh`: it's the author's Pi script and commits and pushes to the repo. On a Linux service, run `./install.sh apply build` and `./install.sh apply service` with the same variables exported.

## Conversation mode (optional)

Talking to an agent and hearing its replies (the headphones button by the message box) needs speech recognition on the machine that runs Meatspace:

```sh
scripts/install-speech.sh
```

It takes about 700 MB of disk, and about 1 GB of memory while you're using it (freed ten minutes after). No root, no restart, and no audio leaves the machine. English only. Replies are read aloud by the browser's own on-device voice. The microphone needs HTTPS (or `localhost`); a proxy must not send a `Permissions-Policy` that blocks `microphone` or `screen-wake-lock`, and a page embedding the chat (`?embed=1`) from another origin needs `allow="microphone; screen-wake-lock"` on its frame.

## Other hosts (optional)

Agents can run on other machines you can reach over SSH (or any command that gives a shell on them). On each one, install Node and Claude Code and log in to `claude` there. The server runs the host's command here and talks to Claude's adapter over its stdio, so nothing else is installed on the host and nothing listens there.

In the app, open Admin › Hosts and add a host with:

- a `command` that starts the adapter on the host, e.g. `ssh -T -o BatchMode=yes -o ConnectTimeout=10 myhost claude-agent-acp`. `claude-agent-acp` has to be on the host's `PATH`: install it there with `npm i -g @agentclientprotocol/claude-agent-acp`.
- a `prefix` that runs other commands there, e.g. `ssh -T -o BatchMode=yes -o ConnectTimeout=10 myhost`. It's used for the folder browser and terminals.
- `roots`: the folders on that host sessions may work in.

Use key-based SSH, since the command must never prompt. Then use the host's Check button. The same can be written by hand in `hosts` of `<config>/settings.json`; [Agents and roles](AGENTS.md) shows an example.

## Troubleshooting

- **The page loads but every request is dropped:** `MEATSPACE_ALLOWED_SOURCE` is set to an address your browser doesn't connect from.
- **First run says an agent CLI isn't ready:** `claude --version` and `claude auth status` must work in the environment the server runs in; under a service that has a smaller `PATH` than your shell.
- **Terminals tab is empty or errors:** herdr-core isn't running or its socket isn't where the server looks (`MEATSPACE_HC_SOCKET`).
