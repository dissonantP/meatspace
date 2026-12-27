# Deploy (the Pi)

On the Pi it runs as the systemd user service `meatspace`, with the agents in one of their own, `meatspace-agents`. It's reached at `https://meatspace.<domain>` (the old `meatstick.<domain>` redirects there) through private Traefik and Authelia. `./install.sh` sets it up (the Pi installer's `meatspace` module calls it step by step; `./install.sh steps` lists them). There it listens on `meatstick-net`'s gateway `10.200.252.1:8095` and serves only private Traefik (`MEATSPACE_ALLOWED_SOURCE`, which drops every other peer). The config folder is `$SERVICES_DIR/Meatstick/config`.


To deploy a new version: `./deploy.sh` (wait, pull, build, restart; dependencies are reinstalled into a staging folder and swapped in only when `package.json` or the lockfile changed, so running agents never lose their CLI). Terminals and this machine's agents keep running, unless the deploy changes what runs the agents (`server/src/agents/holder/`, an adapter, an agent CLI or Node): then they end and are resumed from their transcripts. Agents on other machines always are.

It first waits until no agent that the restart would end is working (a turn, a subagent or other background work), nor a schedule's shell command, for 30 minutes at most (`--wait MINUTES` for another limit). An agent waiting on your answer doesn't count, nor does the space the deploy is started from (`--from`, by default the one named in `<config>/publish-alert-space`). Meanwhile the app says a restart is waiting, and your own messages go through, but agents' messages and schedules that come due stay on disk and go on after the restart, or if the deploy fails. `./deploy.sh --now` doesn't wait, and takes over from a deploy that does. An agent starts it outside the service (`systemd-run --user`), or a deploy that ends the agents ends itself too.

To go back to a version from before `meatspace-agents`, put main back to it first (revert the merge and push). That version runs the agents itself, and two would write the same transcripts, so both services stop before it's deployed, the server first:

```
systemd-run --user --collect sh -c 'systemctl --user stop meatspace; systemctl --user disable --now meatspace-agents; cd ~/Desktop/Projects/meatstick && ./deploy.sh --now'
```

It ends every agent, and Meatspace is away until the build is through. The agents are then resumed from their transcripts. If that build fails, both stay stopped: `systemctl --user start meatspace` starts the last version that was built, which then runs the agents itself. That starts `meatspace-agents` too, without any agents; running the command above again once the build works ends it.

A running agent CLI keeps the settings it was started with. After a change to those that isn't in the holder or an adapter (the environment or config Codex gets, or what Meatspace tells an adapter it can do), restart what runs the agents too: `systemd-run --user --collect sh -c 'systemctl --user stop meatspace; systemctl --user restart meatspace-agents; systemctl --user start meatspace'`.
