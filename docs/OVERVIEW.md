# Overview

Meatspace is a hierarchical harness for multitaskers. It runs on top of agent CLIs (Claude Code, Codex) instead of having its own agent loop, and lives entirely in the browser.

## Core ideas

- **Spaces**: work lives in a tree of nestable spaces. Each can have an agent, notes and files, or nothing.
- **Roles**: agent definitions are Markdown files with frontmatter (a superset of Claude Code's agent format). They are templates, so many instances of one role can run in parallel.
- **Chain of command**: agents report upward. A space's manager is the agent of the nearest space above it. Each agent has one serialized inbox; managers get briefings of what changed under them.
- **A layer on the agent CLIs you already use**: it drives the `claude` you have installed and logged in to, over ACP (Agent Client Protocol), and never calls the Claude API or offers its own login.
- **Terminals and hosts**: shells that outlive the server (via herdr-core), and agents that can run on other machines.
- **Runs on your machine**: directly on the host, not in Docker, with state in a config folder.

## Run and check

- Run: `OPENUI_TELEMETRY_DISABLED=1 npm ci && npm run build && npm start` (see [[docs/INSTALL|INSTALL]]; `npm run dev` for development, see [[docs/DEVELOPMENT|DEVELOPMENT]]).
- Check: `npm run check` (lint, token lint, type check and the unit tests related to changed files).

## More

- [[docs/ARCHITECTURE|Architecture]], [[docs/AGENTS|agents and roles]], [[docs/CHAIN_OF_COMMAND|chain of command]], [[docs/TERMINALS|terminals]], [[docs/SECURITY|security]].
