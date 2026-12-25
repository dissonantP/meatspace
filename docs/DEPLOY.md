# Deploy (the Pi)

On the Pi it runs as the systemd user service `meatspace`, reached at `https://meatspace.<domain>` (the old `meatstick.<domain>` redirects there) through private Traefik and Authelia. `./install.sh` sets it up (the Pi installer's `meatspace` module calls it step by step; `./install.sh steps` lists them). There it listens on `meatstick-net`'s gateway `10.200.252.1:8095` and serves only private Traefik (`MEATSPACE_ALLOWED_SOURCE`, which drops every other peer). The config folder is `$SERVICES_DIR/Meatstick/config`.


To deploy a new version: `./deploy.sh` (wait, pull, build, restart; dependencies are reinstalled into a staging folder and swapped in only when `package.json` or the lockfile changed, so running agents never lose their CLI). A restart kills running agents; a session reopened afterwards resumes from its transcript. Terminals keep running.

It first waits until no agent is working (a turn, a subagent or other background work), for 30 minutes at most (`--wait MINUTES` for another limit). An agent waiting on your answer doesn't count, nor does the space the deploy is started from (`--from`, by default the one named in `<config>/publish-alert-space`). Meanwhile the app says a restart is waiting, and your own messages go through, but agents' messages and schedules that come due stay on disk and go on after the restart, or if the deploy fails. `./deploy.sh --now` doesn't wait, and takes over from a deploy that does. An agent starts it outside the service (`systemd-run --user`), or the restart kills the deploy too.
