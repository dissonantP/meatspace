# Meatspace

A hierarchical harness for multitaskers. It runs on top of agent CLIs (Claude Code, Codex) instead of having its own agent loop: work lives in nestable spaces, each can have an agent, and agents report up the space tree.

Status: early. Formerly called Meatstick, so some names (config folder, network, settings) still say so.

Needs Node 24 or newer and a local `claude` login. There is one password and no user accounts. Keep it on localhost or behind a private proxy, never on the LAN or the internet; see [Security](docs/SECURITY.md).

## Security

An agent can run anything as the user running the server: it can set the command of a machine or task, and in auto or bypass permission mode the Allow/Deny card is skipped. Treat anyone with the password, and every agent, as having shell access to that machine.

## Get started

[Install](docs/INSTALL.md): set it up on a fresh machine.

## Docs

- [Overview](docs/OVERVIEW.md): the spec, core ideas, decisions and dev process.
- [Architecture](docs/ARCHITECTURE.md): code layout, activity log, notifications, usage.
- [Agents and roles](docs/AGENTS.md): ACP sessions, other machines, roles.
- [Chain of command](docs/CHAIN_OF_COMMAND.md): who manages whom, inboxes, briefings, schedules.
- [Terminals](docs/TERMINALS.md): shells held by herdr-core that outlive the server.
- [Security](docs/SECURITY.md): the login and how to expose it.
- [Development](docs/DEVELOPMENT.md): run from source, dev server, checks and tests.
- [Deploy](docs/DEPLOY.md): running it as a systemd service on the Pi, and the Meatstick to Meatspace rename.
