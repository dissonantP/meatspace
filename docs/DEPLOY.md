# Deploy (the Pi)

On the Pi it runs as the systemd user service `meatspace`, reached at `https://meatspace.<domain>` (the old `meatstick.<domain>` redirects there) through private Traefik and Authelia. `./install.sh` sets it up (the Pi installer's `meatspace` module calls it step by step; `./install.sh steps` lists them). There it listens on `meatstick-net`'s gateway `10.200.252.1:8095` and serves only private Traefik (`MEATSPACE_ALLOWED_SOURCE`, which drops every other peer). The config folder is `$SERVICES_DIR/Meatstick/config`.


To deploy a new version: `./deploy.sh` (pull, build, restart; dependencies are reinstalled into a staging folder and swapped in only when `package.json` or the lockfile changed, so running agents never lose their CLI). A restart kills running agents; a session reopened afterwards resumes from its transcript. Terminals keep running.
