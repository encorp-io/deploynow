# Changelog

All notable changes to DeployNow are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/): a major version can need manual steps
(they are listed under **Upgrading**), minor versions add features, and patch
versions fix bugs. Every version upgrades the database by itself.

## [Unreleased]

### Fixed

- Overview: the latest deploy's log no longer squashes its lines together when the log is longer
  than the panel.
- Endpoints: a machine that joins through the agent shows "connects out over mutual TLS" instead
  of ":null".

## [1.4.1] - 2026-12-09

Publishes the 1.4.0 changes as Docker images. The 1.4.0 release build failed before it
pushed the server image, so `1.4.0` was never available to pull; 1.4.1 contains everything
listed under 1.4.0.

### Fixed

- The release build of the server image for arm64 failed in `prisma generate` with schema
  errors that aren't in the schema ("The following fields do not exist in this model"). The
  arm64 image is built under emulation (QEMU), where V8's optimizing WebAssembly compiler
  produces wrong code for Prisma 7's schema parser. The image build now runs the Prisma CLI
  with V8's baseline WebAssembly compiler only (`--liftoff-only`), which is correct on every
  platform. The image that runs is unchanged.
- CI now also checks arm64 on real arm64 hardware before every merge and release: install,
  the start-up migrations, and building and starting the image until it reports healthy.

### Changed

- The website moved to [deploynow.io](https://deploynow.io); the Claude and Codex plugins
  link there.

### Upgrading

- No manual steps. Update from Settings → Updates, or set `DEPLOYNOW_TAG=1.4.1` and run
  `docker compose pull && docker compose up -d`. Coming from 1.3.0, the 1.4.0 notes below
  apply (a new table for Git accounts, added on start).

## [1.4.0] - 2026-12-09

Private repositories on GitHub, GitLab, Bitbucket or your own Git server now deploy with
their own Git accounts, kept apart from registry logins, and **Check access** says which
account can read a repository or exactly why GitHub refused it. Sign-in picks up the latest
next-auth security fixes, and the database layer moves to Prisma 7.

### Added

- **Git accounts**, separate from registry logins: tokens for private repositories on GitHub, GitLab, Bitbucket or your own Git server. Shared ones under Settings → Git accounts (optionally for one project), your own under Account → My Git accounts, and a picker on each Git app. A token is only sent to its own host. `ghcr.io` registry logins are no longer used for Git.
- **Check access** on a Git app, and **Test** with a repository on a Git account: says which account can read the repository, or why GitHub refused it (token type and scopes, SSO, organization policy, repository not selected). Deploy logs and readiness checks give the same reason. MCP: `list_git_accounts` and `check_git_access`.

### Changed

- Dependency updates: Next.js 16.5.0 and other minor and patch updates (jose, ws,
  lucide-react, cron-parser, postcss), and newer GitHub Actions for CI and releases.
- Prisma 7 (from 5.22), with the better-sqlite3 driver adapter and `prisma.config.ts`.
  Dates are still stored as Unix milliseconds, so existing databases need no data
  migration. The Docker image is about 250 MB larger, for the Prisma 7 tooling that runs
  migrations on start.
- For contributors: Prisma commands and the migration scripts read the database URL from
  `prisma.config.ts` (which loads `.env`), the seed command moved there from
  `package.json`, and `prisma db push --skip-generate` no longer exists.

### Fixed

- A Git deploy that GitHub refuses with `403 Write access to repository not granted` now says which tokens were tried and why each was refused, and tries without a token last, so a stale token can't break a public repository.

### Security

- Sign-in uses next-auth 5.0.0-beta.32 with the security fixes in `@auth/core` 0.41.3.

### Upgrading
- No manual steps. Update from Settings → Updates, or set `DEPLOYNOW_TAG=1.4.0` and run
  `docker compose pull && docker compose up -d`. The database upgrades itself on start
  (a new table for Git accounts).
- Git apps that deploy today keep working: the GitHub token in **Settings → GitHub** is
  still used for github.com, after any Git accounts. For other Git hosts, or to give
  one project its own token, add a Git account and press **Check access** on the app.

## [1.3.0] - 2026-12-09

An AI assistant can now take a repository all the way to a running service over MCP:
project, environment, app, domain, backups and the first deploy, while secret values and
risky steps stay with a person in the DeployNow UI. Operators can set up projects and apps
without an admin, and updating DeployNow from Settings works on Docker from snap again.

### Added

- AI assistants can set up a new service end to end over MCP: `create_project`,
  `create_environment`, `create_app` (checks the repository, compose policy, images and
  `.env.example` first, with `dry_run`), `update_app_source`, `add_domain`, `check_domain`,
  `create_backup_policy`, `get_app_readiness` and a `deploy_app` that refuses apps that
  aren't ready. No tool accepts or returns a secret: `request_env_secrets` and
  `request_registry_login` give the person a DeployNow link where they type the values
  (or let DeployNow generate them). The first deploy, removing a domain and removing a
  backup policy wait for the person to confirm on a link.
- AI connections can be limited to some projects, may create 5 apps a day
  (`MCP_MAX_APPS_PER_DAY`), and each project has a **What the agent did** page.

### Changed

- Operators can now create and change projects, environments, apps, domains and backup
  policies in the UI, the API and MCP. Deleting projects, apps and environments, reading
  secrets back, webhooks, project-wide registry logins and backup destinations stay with
  admins. Operators may fill in secret values, which stay write-only.

### Fixed

- Updating DeployNow from Settings no longer fails with "has no valid signature … exec
  /ko-app/cosign: operation not permitted" on hosts that can't run programs under
  `no-new-privileges` (such as Docker from snap). The signature check runs cosign again
  with less hardening there, and says when cosign couldn't run instead of calling the
  image unsigned.

### Upgrading
- No manual steps. Update from Settings → Updates, or set `DEPLOYNOW_TAG=1.3.0` and run
  `docker compose pull && docker compose up -d`. The database upgrades itself on start.
- Operators can now create projects, environments, apps, domains and backup policies.
  Check who has the operator role under Team, and give the viewer role to anyone who
  shouldn't. Existing AI connections keep access to every project you can reach until
  you limit them under Account → AI connections.

## [1.2.0] - 2026-11-30

Containers DeployNow didn't start now show up in Projects and compose stacks can be adopted
as apps, the installer runs on every common system (snap Docker, macOS, Windows), every app
shows when an update is available, and a built-in Guide plus an MCP prompt let any AI
assistant prepare a repository for DeployNow.

### Added
- **Guide inside DeployNow**: a new **Guide** page explains how DeployNow works (endpoints,
  projects, the four kinds of app, deploys and rollbacks, variables and secrets, domains,
  volumes and backups, registries and updates, monitoring, AI and the API) and exactly what an
  app needs to be deployable. The app form, the Environment and Domains tabs and AI
  connections link to the matching page.
- **"Prepare this app for deploy in DeployNow" from any AI assistant**: the MCP server now has
  a `prepare_app_for_deploynow` prompt and tool, a `get_guide` tool and the guide as
  `deploynow://guide/…` resources, so a connected Claude, ChatGPT or Codex gets the full
  requirements with this server's address and prepares the repository.
- **DeployNow plugin for Claude Code and OpenAI Codex**, downloadable from the Guide page with
  this server's connector filled in: the `deploynow-ready` skill, `/deploynow:prepare` and
  `/deploynow:deploy`, and the MCP connection (Codex: skill, `AGENTS.md` and `config.toml`).
  The repository is also a Claude Code marketplace (`/plugin marketplace add encorp-io/deploynow`).
  The guide pages, MCP instructions, skill and plugins are all built from `docs/guide/*.md`
  (`npm run guide`), and a test fails when they drift apart.
- **Containers that ran before DeployNow show up in Projects**: a "Not managed by DeployNow"
  folder lists them per endpoint. Containers started with `docker compose` are grouped into
  their stacks, the way Portainer shows stacks it didn't create; the rest are under
  Standalone containers. Open a stack to start, stop or restart all of it, or a container for
  its logs, console and details, with the same permissions and protections as the endpoint
  page. DeployNow's own, helper and proxy containers never appear there; containers of a
  deleted app are marked as left over.
- **Manage an existing compose stack with DeployNow**: admins can turn a stack into a compose
  app. The compose file is rebuilt from the running containers (images, ports, volumes,
  networks, restart policies, healthchecks, dependencies); environment values are read from
  the containers and stored as the app's variables, credential-like ones as secrets, never in
  the file or the browser. The app keeps the stack's compose project, so its first deploy
  recreates the containers in place and keeps the named volumes and their data. Host bind
  mounts, privileged containers and external networks are flagged up front, since the compose
  rules refuse them unless `DEPLOYNOW_COMPOSE_POLICY=trusted`.
- **The installer works everywhere**: `setup.sh` now also runs on macOS (Docker Desktop,
  OrbStack or Colima, installing Docker Desktop with Homebrew when nothing is there), with
  Docker from the Ubuntu snap (installs into `/var/snap/docker/common/deploynow`), and on
  distributions get.docker.com doesn't cover (Rocky, Alma, Amazon Linux, Alpine, Arch,
  openSUSE), adding the Compose plugin when it's missing. New `setup.ps1` for Windows with
  Docker Desktop: `irm https://raw.githubusercontent.com/encorp-io/deploynow/main/setup.ps1 | iex`.
  `DOCKER_GID` is read from inside a container, so the socket works on Docker Desktop too.
- **Update available for every app**: every deployed app is checked about once an hour,
  auto-update on or not, and the app page shows what is new. Apps on a pinned tag
  (`4.55`, `17-alpine`, `sha-82e99af`) now see newer tags too: the newest version of the
  same shape, or the newer build `latest`/`main` points to. Image apps, and compose images
  written as one variable, switch to the new tag from the banner. New notification event
  *App update available*.
### Fixed
- **Host CPU, memory and disk with Docker from the Ubuntu snap**: the machine's own usage
  stayed empty on Overview and Monitoring, because the probe mounted /var/lib/docker, which the
  confined snap refuses. The probe now measures the data folder Docker reports
  (/var/snap/docker/common/var-lib-docker with the snap), and runs without the mount when even
  that is refused.
- **setup.sh** piped into bash (`curl … | sudo bash`) ended silently right after "Pulling":
  `docker compose run` read the rest of the script from stdin. The script is now read in
  full before it runs, and Compose never gets stdin.
- **setup.sh** stopped at the image pull with "no configuration file provided: not found"
  and wrongly said there was no stable release yet. Every Compose call now names
  `/opt/deploynow/docker-compose.yml`, the file is checked before anything starts (with a
  clear message when Docker is the Ubuntu snap, which can't read `/opt`), it falls back to
  `edge` only when GitHub has no release at all, and a refused pull says so.
- Compose apps never showed that an update was available.
- Image updates: containers from registries other than GHCR were looked up on Docker Hub,
  and private images were checked without the registry login.
- **Settings → Updates on edge or latest** no longer offers "Pull and update" when the
  registry still has the build that runs. It says you run the newest build instead of
  failing with "… is the image DeployNow already runs."

### Upgrading
- No manual steps. Update from Settings → Updates, or set `DEPLOYNOW_TAG=1.2.0` and run
  `docker compose pull && docker compose up -d`. The database upgrades itself on start.

## [1.1.0] - 2026-11-28

Auto-update for every kind of app, a choice of update channel, and a round of security
hardening. **Read Upgrading below before you update:** a few setups that 1.0.0 allowed
are now refused.

### Added
- **Auto-update for compose and Git apps** (app → Settings → Auto-update): compose apps
  follow new digests of the images in their compose file, Git apps poll their branch for
  new commits (no webhook needed), and image apps keep following their tag. Checks run on
  a schedule, optionally only in a maintenance window (days, hours, time zone). A failed
  or unhealthy update is rolled back to the previous deployment, with compose images pinned
  to the digests that ran before, and isn't retried. New notification events and audit
  entries. Digest checks now work with any v2 registry, not only GHCR and Docker Hub.
  See [docs/auto-update.md](docs/auto-update.md).
- **Update channel** (Settings → Updates): updates follow *stable* (the newest release,
  pinned, e.g. `1.1.0`), *edge* (every build from `main`) or the tag DeployNow was started
  with. Update now and auto-update both use it, and a channel switch moves `DEPLOYNOW_TAG`
  in the compose `.env` too.
- **Signed images:** images are signed with cosign (keyless) and published with SLSA
  provenance and an SBOM; each release lists its image digests in `image-digests.txt`.
  Self-update and auto-update check the new image's signature (and, for a release, its
  digest) before switching, and the updater starts only the image that was checked.
  `DEPLOYNOW_VERIFY_IMAGES=off` skips the check.

### Changed
- Image apps with "Redeploy when the image tag gets a new digest" move to the new
  auto-update setting by themselves, with the same pace (every minute).
- Rolling back a compose app starts the images that deployment ran (by digest), not
  whatever their tags point to now.
- The image is built on Node.js 26 (was 22).
- `setup.sh` takes `docker-compose.yml` from the release it installs.

### Fixed
- The knob of toggle switches sits in the right place again.

### Security
- **Compose sandbox:** compose apps (inline, Git and templates) can no longer reach the
  host. Deploys refuse `privileged`, extra capabilities, devices, host namespaces
  (`pid`/`ipc`/`network_mode: host`), `use_api_socket`, privileged builds, bind mounts,
  foreign or external volumes and networks, `include`/`extends` and
  `env_file`/`secrets`/build paths outside the app, and `traefik.*` labels the app did
  not get from its domains. The check runs on the fully interpolated config, so `${VAR}`
  tricks do not get around it. Git checkouts with symlinks that point outside the
  repository are refused.
- Putting an app on an endpoint (new app, template, build server, environment default)
  now needs operator rights on that endpoint, not just admin on the project.
- Apps can no longer route DeployNow's own domain (on any path), or a host or preview
  domain that another project already uses.
- **Microsoft sign-in for any work account** (tenant `organizations` or `common`) no longer
  matches or creates accounts by email unless the token carries `xms_edov`, so another
  Entra tenant can't sign in as one of your people by giving its user their address.
  Accounts already linked keep working.
- A session is accepted only for the user it was created for, and expired sessions are
  refused on API calls too.
- Viewers no longer see pending invites, who has 2FA off, last sign-ins, other people's
  endpoint grants, or the Vault role id and CA certificate.
- The AI connection consent page shows request errors itself instead of redirecting to a
  newly registered app's address.
- The current password, step-up codes, turning 2FA off and new recovery codes share one
  limit of 10 tries per 15 minutes.
- Cookie requests that change something and carry no `Origin` are refused when the browser
  marks them as coming from another site.
- **Registry test can't reach internal addresses:** testing a registry login resolves the
  host first and refuses metadata and link-local addresses for everyone, and loopback and
  private ranges for non-admins. The token realm must be https, redirects aren't followed,
  and errors no longer echo the remote answer. Auto-update digest checks go through the
  same guard (metadata and link-local refused, redirects checked hop by hop).
- **Client IP behind the domain can't be spoofed:** nginx trusts `X-Real-IP` and
  `X-Forwarded-Proto` on the Traefik port only with a per-install secret that the domain
  route adds (kept in `/data/proxy-secret`). Port 9444 sends HSTS when it has a real
  certificate.
- **Secrets inside containers:** container env values are now admin only, and an app
  container's env values need access to that app's secrets. DeployNow's own container,
  the updater and backup/task helpers never show env values or open a console; their
  logs are admin only and only owners can stop or remove them. Credential-like label
  values (such as the domain route's proxy secret or Traefik basic-auth users) are
  masked in container details. See [docs/security.md](docs/security.md).
- GitHub Actions are pinned to commit SHAs.
- `setup.sh` removes `ADMIN_PASSWORD` from `.env` after the first start and recreates
  the container, so `docker inspect` no longer shows it; DeployNow warns while it is
  still set.
- The app's files in the image belong to root, so the `nextjs` user can't change them.

### Upgrading
From 1.0.0, **Settings → Updates → Update now** works as before (or set
`DEPLOYNOW_TAG=1.1.0` and run `docker compose pull && docker compose up -d`). The
database upgrades itself. Before you update, check these:

- **Compose apps that use the host** (bind mounts such as `/var/run/docker.sock` or
  `/srv/data`, `privileged`, `network_mode: host`, devices, external volumes) fail their
  next deploy with a message naming the setting. Running containers keep running. Move
  the data to a named volume, or, on a single-tenant install where every project admin
  is trusted, set `DEPLOYNOW_COMPOSE_POLICY=trusted` on the DeployNow container to lift
  these rules.
- **Microsoft sign-in with `organizations` or `common`:** add the `email` and `xms_edov`
  optional claims to the ID token in the app registration (Token configuration), or
  switch to your tenant id. Otherwise people who haven't signed in with Microsoft before
  can't be matched to their account. People already linked keep signing in.
- **Project admins who create apps** now need operator rights on the endpoint (an
  instance-wide operator role or an endpoint grant under Settings → Users). Existing apps
  keep running and deploying.
- **Container env values** are admin only. Give people who need them access to the app's
  secrets, or the admin role.
- **Self-update checks signatures** from now on, so DeployNow needs to reach ghcr.io,
  `rekor.sigstore.dev` and `tuf-repo-cdn.sigstore.dev`. Behind a registry mirror or
  without internet access, set `DEPLOYNOW_VERIFY_IMAGES=off`.
- **`ADMIN_PASSWORD`:** installs from 1.0.0 still have it in `.env`, and DeployNow now logs a
  warning about it. Remove it once the first account exists:
  `sed -i '/^ADMIN_PASSWORD=/d' .env && docker compose up -d`.
- Registry logins on loopback or private addresses can only be tested by admins.

## [1.0.0] - 2026-11-27

The first public release of DeployNow, a self-hosted replacement for Portainer and
Dokploy. It is the successor of Encorp Deployer, rebuilt as a standalone product.

### Added
- **Machines:** the local Docker socket, SSH and Docker TLS endpoints, and an outbound
  agent with mutual TLS for machines behind NAT (amd64 and arm64).
- **Containers:** explorer with logs, stats, console, inspect, images, volumes,
  networks, prune, and update checks with auto-update for floating tags.
- **Apps:** projects and environments; deploys from an image, a Dockerfile or compose
  file in Git, or a pasted compose file; zero-downtime replace, deployment logs,
  rollback, GitHub push-to-deploy and pull request previews; optional build server.
- **Domains:** managed Traefik with Let's Encrypt (HTTP or Cloudflare DNS), or an
  existing Traefik; redirects and password protection; a domain for DeployNow itself.
- **Secrets:** environment variables with encrypted, write-only secrets masked in logs,
  and HashiCorp Vault references.
- **Registries:** shared service-account logins and personal logins per account.
- **Backups:** restic to R2, S3, B2 or any S3 service: volumes, folders, databases,
  whole apps and DeployNow itself, with retention, restores, recovery kits and
  monthly restore drills.
- **Operations:** scheduled tasks, monitoring and alerts, notifications (Slack,
  Discord, Telegram, email, signed webhooks), per-container usage history and a
  Prometheus endpoint with a Grafana dashboard.
- **Access:** TOTP 2FA, passkeys, Google, Microsoft and OpenID Connect sign-in,
  roles with per-endpoint and per-project grants, step-up for destructive actions,
  revocable sessions and an audit log.
- **Automation:** API tokens, an OpenAPI description, the `deploynow` CLI, and an
  MCP server with OAuth 2.1 for Claude, ChatGPT and other AI apps.
- Versioned database migrations, with a copy of the database in `/data/db-backups`
  before each upgrade.
- `GET /api/health`, a Docker health check, the version in the sidebar, and a
  one-line installer (`install.sh`).
- **Overview dashboard:** a home page with machines, apps, CPU, memory and backups at a
  glance, the latest deploy log, each machine's load over 24 hours, the busiest apps and alerts.
- **Usage per service:** on a project page, every app lists its services (containers) with
  their CPU, memory and network, and the app total.
- **Monitoring:** CPU and memory lines per machine, and an apps and services view (now, or the
  average over 1 hour to 30 days) with a filter, sorting and containers DeployNow did not deploy.
- **One-command setup:** `curl -fsSL https://raw.githubusercontent.com/encorp-io/deploynow/main/setup.sh | sudo bash`
  asks for a domain, port, admin email and password (Enter keeps the defaults), installs
  Docker if it's missing, writes `docker-compose.yml` and `.env` and starts DeployNow.
  `--yes` runs it without questions; `install.sh` still works and runs `setup.sh --yes`.
- **`DEPLOYNOW_DOMAIN`:** serve the UI on a domain from the first start. DeployNow turns on
  the managed edge proxy, gets a Let's Encrypt certificate (to `ACME_EMAIL`) and switches to
  the domain once it answers, the same as Settings → Domain. `DEPLOYNOW_PORT` picks the
  dashboard's host port.
- **Self-update:** Settings → Updates → **Update now**. DeployNow pulls the new image,
  then a short-lived `deploynow-updater` container (started from DeployNow's own image,
  with the Docker socket and the data volume, no network) replaces DeployNow with the
  same configuration, waits for its health check, and rolls back to the previous
  container, with the database copied just before the switch, when the new version
  doesn't come up healthy. A pinned tag (`1.0.0`) moves to the newest release and
  `DEPLOYNOW_TAG` in the compose `.env` moves with it; `latest`, `edge` and `1.0` are
  pulled again. Optional **auto-update**, any time or within one hour of the day; a
  version that rolled back isn't tried again. The outcome lands in the audit log and
  the new "DeployNow updated itself (or rolled back)" notification.
  `DEPLOYNOW_SELF_UPDATE=off` turns it off.
- **Import .env:** upload, drop or paste a .env file on an app's Environment tab. It reads
  comments, quotes, multi-line values and `export`, previews what changes, lets you merge
  (file wins), add new only or replace all, imports password and token names as secrets,
  and saves right away. The tab also shows when there are unsaved changes.
- **Forms and dialogs:** redesigned dropdowns (themed menu with keyboard support and a
  filter for long lists), text fields, checkboxes, radios and toggle switches, and
  dialogs (lit edge, icon header, focus kept inside, bottom sheet on phones).
- **Templates:** 22 one-click apps (databases, n8n, WordPress, Ghost, Directus,
  Plausible, Umami, Metabase, Grafana, Uptime Kuma, Gitea, Adminer, pgAdmin, Mailpit,
  RabbitMQ, Meilisearch, NocoDB, Vaultwarden, Nextcloud). Passwords and keys are
  generated and stored as secrets; the app can get its domain and a nightly backup
  policy (database dump plus data volumes) as it is created. See docs/templates.md.
- **Uptime checks:** HTTP(S) and TCP checks from DeployNow every 30 seconds to an hour,
  with expected status codes, a keyword, response-time history (14 days), daily uptime
  (90 days), incidents, `uptime.down` / `uptime.up` / `uptime.cert` notifications and
  a public status page at `/status`. See docs/uptime.md.
- **Mailgun** as a notification channel, next to SMTP email.
- **New version notice:** DeployNow reads its GitHub releases twice a day and tells
  admins (a banner and Settings → Updates) and the channels subscribed to
  `update.available`. Turn it off in Settings or with `DEPLOYNOW_UPDATE_CHECK=off`.

### Changed
- **2FA is optional on a new install.** Owners can require it for everyone under
  Settings → Security and sign-in, or with `REQUIRE_2FA=true` on the first start.

### Security
- The Settings GitHub token is only sent to github.com (and `GITHUB_HOSTS`) when cloning.

### Upgrading
- From Encorp Deployer 1.x: see [docs/upgrading.md](docs/upgrading.md#from-encorp-deployer-1x).
- Image tags changed: `latest` is now the newest stable release and `edge` follows `main`.

[Unreleased]: https://github.com/encorp-io/deploynow/compare/v1.4.1...HEAD
[1.4.1]: https://github.com/encorp-io/deploynow/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/encorp-io/deploynow/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/encorp-io/deploynow/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/encorp-io/deploynow/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/encorp-io/deploynow/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/encorp-io/deploynow/releases/tag/v1.0.0
