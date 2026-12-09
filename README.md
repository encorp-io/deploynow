<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/deploynow-logo-dark.svg">
  <img alt="DeployNow by encorp.ai" src="brand/deploynow-logo-light.svg" height="72">
</picture>

**Ship to every Docker machine you own.**<br>
Self-hosted control plane for your Docker machines: deploy apps, manage containers, back up data and watch it all from one place.

[Quick start](#quick-start) · [Docs](docs/README.md) · [Changelog](CHANGELOG.md) · [encorp.ai](https://encorp.ai)

[![CI](https://github.com/encorp-io/deploynow/actions/workflows/ci.yml/badge.svg)](https://github.com/encorp-io/deploynow/actions/workflows/ci.yml)
[![Docker](https://github.com/encorp-io/deploynow/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/encorp-io/deploynow/actions/workflows/docker-publish.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-1D9CFF.svg)](LICENSE)
[![by encorp.ai](https://img.shields.io/badge/by-encorp.ai-1D9CFF.svg)](https://encorp.ai)

<br>

<img alt="An AI assistant deploys my-amazing-ai-product through DeployNow" src="docs/screenshots/agent-deploy.gif" width="900">

<sub>Illustration of a real MCP session: an AI assistant takes an app to a running service with a domain. Secrets go through a link in DeployNow, never through the chat.</sub>

</div>

**DeployNow by [encorp.ai](https://encorp.ai)** replaces Portainer and Dokploy with one app. It talks to Docker directly on the machine it runs on and on remote machines, deploys your apps from images or Git, puts them behind Traefik with SSL, and backs up their data with encrypted restic snapshots. It runs as a single container with an embedded SQLite database.

## Five things it does best

### 1. Your AI agent deploys, and never sees a secret

DeployNow has a built-in MCP server, so Claude, ChatGPT, Claude Code or Codex can take a repository to a running service: create the project and app, set variables, add a domain and a backup policy, check readiness and deploy. No tool takes or returns a secret value. The agent sends you a link, you type the secret into DeployNow, and the first deploy waits for your OK. Every call is listed on the project's "What the agent did" page. See [AI connectors](docs/ai-connectors.md).

<table>
  <tr>
    <td width="50%"><img alt="Secrets the agent asked for, entered by a person in DeployNow" src="docs/screenshots/agent-secrets-dark.png"></td>
    <td width="50%"><img alt="What the agent did: every MCP call and request in a project" src="docs/screenshots/agent-activity-dark.png"></td>
  </tr>
</table>

### 2. Every machine you own, even behind NAT

The local Docker socket, servers over SSH or TLS, and machines behind NAT or CGNAT through a small outbound agent with mutual TLS, so no port needs to be open. The Overview shows all of them with CPU, memory, disk and the latest deploy.

<table>
  <tr>
    <td width="50%"><img alt="Overview with three machines, the latest deploy and alerts" src="docs/screenshots/overview-dark.png"></td>
    <td width="50%"><img alt="Endpoints: a local socket, a VPS over TLS and a Raspberry Pi behind NAT" src="docs/screenshots/endpoints-dark.png"></td>
  </tr>
</table>

### 3. From Git to a domain with SSL

Deploy a Dockerfile or a compose file from GitHub, GitLab, Bitbucket or your own Git server, or an image from GHCR or Docker Hub. Each project has environments such as production and staging, each on its own machine. Traefik gets the Let's Encrypt certificate, and every deploy keeps its log and can be rolled back.

<table>
  <tr>
    <td width="50%"><img alt="A project with production on a VPS and staging on a Raspberry Pi" src="docs/screenshots/project-dark.png"></td>
    <td width="50%"><img alt="A compose app from Git with its domain and recent deployments" src="docs/screenshots/app-git-dark.png"></td>
  </tr>
</table>

### 4. Backups you have actually restored

restic backups of volumes, folders and databases to R2, S3, B2 or any S3 service, encrypted before upload. DeployNow prunes and checks the repository and runs a restore drill every month, so you know the backup works before you need it. See [Backups](docs/backups.md).

<table>
  <tr>
    <td width="50%"><img alt="Backup activity: backup, prune, check and restore drill" src="docs/screenshots/backups-dark.png"></td>
    <td width="50%"><img alt="The log of a successful restore drill" src="docs/screenshots/backups-drill-dark.png"></td>
  </tr>
</table>

### 5. Bring the compose stacks you already run

DeployNow finds the containers and compose stacks that already run on your machines and shows them under "Not managed by DeployNow", with logs and a console. When you are ready, it turns a stack into an app and keeps its named volumes and data.

<table>
  <tr>
    <td width="50%"><img alt="Compose stacks that already run on a machine, not managed by DeployNow" src="docs/screenshots/projects-dark.png"></td>
    <td width="50%"><img alt="Adopting a running compose stack as a DeployNow app" src="docs/screenshots/adopt-dark.png"></td>
  </tr>
</table>

DeployNow ships with a dark theme by default and a matching light theme; switch between light, dark and your system setting from the bottom of the sidebar.

## Features

**Machines and containers**
- Manage the local Docker socket, machines over SSH or TLS, and machines behind NAT through a small outbound agent (mutual TLS, no open port needed).
- Container explorer: start, stop, restart, remove, inspect, live logs and stats, and an in-browser console.
- Images, volumes, networks and prune. Image update checks with auto-update for floating tags such as `latest`.

**Apps and deploys**
- Projects with environments (`production`, `staging`, ...) holding apps.
- One-click templates for 22 apps (PostgreSQL, MySQL, Redis, WordPress, Ghost, Plausible, Umami, Gitea, Nextcloud, Vaultwarden, Grafana and more), with generated secrets, a domain and a nightly backup.
- Deploy from a GHCR or Docker Hub image, a Dockerfile in Git, a compose file in Git, or a pasted compose file.
- Zero-downtime replace for stateless apps, a full log for every deployment, and one-click rollback.
- Push-to-deploy from GitHub webhooks, and pull request previews at `pr-<n>.<your preview domain>`.
- Auto-update for every app: new image digests (also the images in a compose file) and new commits on the branch, with a maintenance window, a health check and automatic rollback.
- Optional build server that builds and pushes to your registry, then pulls on the target. Private registry logins.
- Environment variables and secrets: secrets are encrypted at rest and masked in logs, with optional HashiCorp Vault references.

**Domains and SSL**
- Managed Traefik with Let's Encrypt, by HTTP challenge or Cloudflare DNS. Or join an existing Traefik, such as Dokploy's, to migrate one app at a time.
- Redirects (301 to 308) and password protection per domain.

**Backups**
- restic backups to Cloudflare R2, AWS S3, Backblaze B2 or any S3 service, encrypted before upload.
- Volumes, host folders, databases (Postgres, MySQL/MariaDB, MongoDB, Redis), whole apps, and DeployNow itself, with retention.
- Restore to the original place, a new volume or a database, and monthly automatic restore drills.

**Operations**
- Scheduled tasks (cron) in a container or a one-off container.
- Monitoring and alerts for disk, memory, crash loops, offline agents and failed deploys, backups or tasks.
- Uptime checks (HTTP(S) and TCP) with response-time history, down and up alerts, certificate expiry warnings and a public status page.
- Notifications to Slack, Discord, Telegram, email (SMTP or Mailgun) or a signed webhook.
- A notice when a new DeployNow release is out, with its notes and the upgrade command.

**Security and access**
- Two-factor authentication (TOTP), passkeys, and single sign-on with Google, Microsoft or any OpenID Connect provider.
- Roles (viewer, operator, admin, owner) with per-endpoint and per-project grants.
- A fresh 2FA code for destructive actions, server-side sessions you can revoke, and an audit log.
- API tokens, an OpenAPI description at `/api/openapi.json`, and the `deploynow` CLI.
- AI connectors: a built-in MCP server at `/mcp` with OAuth sign-in, so you can run DeployNow from Claude, ChatGPT and other AI apps. See [docs/ai-connectors.md](docs/ai-connectors.md).
- Make any repository DeployNow-ready with your AI coding agent: the [`deploynow-ready` skill](skills/README.md) adds a Dockerfile, a GitHub Actions image build, a compose file, `.env.example` and a health check.

## Quick start

You need a Linux server (amd64 or arm64) with ports 9444 and 8444 open, or a Mac or
Windows PC with Docker Desktop.

```bash
curl -fsSL https://raw.githubusercontent.com/encorp-io/deploynow/main/setup.sh | sudo bash
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/encorp-io/deploynow/main/setup.ps1 | iex
```

It asks for a domain, port, admin email and password (Enter keeps the defaults), installs
Docker if needed (any Linux distribution, the Ubuntu snap works too), writes
`docker-compose.yml` and `.env`, starts DeployNow and prints where to sign in. `--yes` skips the questions. Prefer to do it by
hand, or want options? See [docs/install.md](docs/install.md).

Then:

1. Sign in. Set up 2FA or a passkey under **Account**; owners can require it for admins under **Settings → Security and sign-in**.
2. The local machine is already added as the `local` endpoint. Add others under **Endpoints**: SSH, TLS, or **Agent** for a machine behind NAT, where you copy the `docker run` command shown.
3. On an endpoint, set up the edge proxy (managed Traefik or an existing one) if you want domains.
4. Optional: under **Settings → Domain**, serve DeployNow itself on a domain such as `deploy.example.com`. It goes through the local endpoint's edge proxy with a Let's Encrypt certificate, and port 9444 keeps working as a fallback.
5. Create a project and an app, add its domain and environment variables, and deploy.
6. Under **Backups**, add an R2 or S3 destination and a policy. Save the recovery kit it shows you.

> **Back up `/opt/deploynow/.env`.** `AUTH_SECRET` encrypts every stored secret; a restored database can't be read without it.

Ports: `9444` for the dashboard and `8444` for agents. You can leave 8444 closed if you don't use agents.

> Mounting the Docker socket gives root on that machine. Anyone who is an admin in DeployNow, or an operator with console access, can act as root on every endpoint they can reach. Keep 2FA on. See [docs/security.md](docs/security.md).

## Documentation

All of it is indexed in [docs/README.md](docs/README.md). The main pages:

- [Install](docs/install.md) and [Upgrading](docs/upgrading.md): versions, image tags, migrations and rolling back.
- [docs/v2.md](docs/v2.md): endpoints, apps, secrets, domains, roles, the agent, SSO, API tokens, previews, moving apps off Dokploy, and upgrading from v1.
- [docs/backups.md](docs/backups.md): backup setup, the recovery kit, restores, drills, and restoring DeployNow itself.
- [Security and hardening](docs/security.md), and how to [report a vulnerability](SECURITY.md).
- [Five-minute tour](docs/demo.md).

## CLI

```bash
npm install -g ./cli
deploynow login --url https://your-server:9444 --token dn_...   # token from Account → API tokens
deploynow apps
deploynow deploy shop/production/web
deploynow rollback shop/production/web <deployment-id>
deploynow backup <policy-id>
deploynow api GET /endpoints
```

`DEPLOYNOW_URL` and `DEPLOYNOW_TOKEN` override the saved login, for CI. Run `deploynow help` for every command.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `AUTH_SECRET` | **Yes** | | Signs sessions and encrypts stored secrets. Keep it safe: if it changes, stored secrets can't be read. `openssl rand -base64 32` |
| `ADMIN_EMAIL` | No | `admin@example.com` | Owner account created on first boot |
| `ADMIN_PASSWORD` | First boot | | Password for that account, at least 12 characters. Ignored once an account exists: remove it afterwards (setup.sh does) |
| `NEXTAUTH_URL` | Recommended | from the request | Public URL. Used for links, SSO and the agent address. A domain set under Settings → Domain takes precedence |
| `IGNORE_PLATFORM_DOMAIN` | No | | `true` ignores the domain stored under Settings → Domain, if it ever needs bypassing without the UI |
| `UI_HTTP_PORT` | No | `9080` | Internal plain-HTTP port Traefik forwards the platform domain to. Not published on the host |
| `DATABASE_URL` | No | `file:/data/deployer.db` | SQLite path |
| `DOCKER_GID` | With the socket | `999` | Group of `/var/run/docker.sock` |
| `DEPLOYNOW_DATA_DIR` | No | the database's folder | Deploy logs, build checkouts and backup staging |
| `AGENT_PORT` | No | `8444` | Port agents connect to; `off` disables it |
| `DEPLOYNOW_VERIFY_IMAGES` | No | on | `off` skips the cosign signature and release digest check before a self-update |
| `DEPLOYNOW_IMAGE_SIGNER` | No | | Certificate identity (regular expression) to require when self-updating from your own image |
| `AGENT_PUBLIC_URL` | No | the platform domain's or `NEXTAUTH_URL`'s host on `AGENT_PORT` | Address agents dial. Can also be set under Settings |
| `AGENT_IMAGE` | No | `ghcr.io/encorp-io/deploynow-agent:<this version>` | Agent image in the join command |
| `RESTIC_IMAGE` | No | `restic/restic:0.18.1` | restic image used for backups on endpoints |
| `DEPLOYNOW_MCP` | No | `on` | `off` turns off the MCP server and OAuth for AI apps |
| `BACKUP_PARALLEL` | No | `2` | Backups that run at the same time |
| `GITHUB_USER`, `GITHUB_TOKEN` | No | | GHCR and private GitHub access. Can also be set under Settings |
| `CERT_FILE`, `KEY_FILE`, `TLS_HOSTNAME` | No | | Your own certificate, or a hostname for the self-signed one |

## Upgrading

```bash
docker compose pull
docker compose up -d
```

Pin a release with `DEPLOYNOW_TAG=1.4.1` in `.env` for predictable upgrades. Database migrations run on start, after a copy of the database is saved to `/data/db-backups/`. Details, image tags and rolling back: [docs/upgrading.md](docs/upgrading.md).

## Landing page

The product website lives in [`site/`](site/): static HTML and CSS with no build step, hosted on Cloudflare Pages (build command empty, output directory `site`). Setup steps and brand notes are in [`site/README.md`](site/README.md).

## How it's built

| Part | Technology |
|---|---|
| App | Next.js 16, React 19, Tailwind CSS v4, Geist type |
| Auth | NextAuth v5 with server-side sessions, TOTP, WebAuthn passkeys, OIDC |
| Data | SQLite through Prisma |
| Docker | dockerode, plus the Docker CLI with compose and buildx for builds |
| Edge | Traefik v3 |
| Backups | restic |
| Agent | Go (`agent/`), mutual TLS over WebSockets |
| CLI | Node 20, no dependencies (`cli/`) |

```
src/app/        pages and API routes
src/lib/        Docker, deploys, backups, agent hub, auth, notifications
agent/          deploynow-agent (Go)
cli/            deploynow CLI
tests/          unit, API and real-Docker integration tests
site/           landing page (Cloudflare Pages)
docs/           user documentation
brand/          logo, icons, colours and type (see brand/README.md)
```

## Development

```bash
npm install
cp .env.example .env        # set AUTH_SECRET
npm run db:migrate         # creates or upgrades the SQLite database
ADMIN_PASSWORD=dev-password-123 npm run db:seed      # creates admin@example.com
npm run dev                 # http://localhost:3000
npm test                    # unit and API tests; integration tests run when Docker is available
```

CI runs the type check, tests with coverage (including real-Docker integration tests), the Go agent tests and a production build on every push. Pushing a `v*.*.*` tag publishes the app and agent images and creates a GitHub release.

## Brand

The DeployNow logo, the encorp.ai logo, icons, colours and type are in [`brand/`](brand/README.md). The app's colour tokens live in `src/app/globals.css`, so the whole UI follows one palette in both themes.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).

<div align="center">
<br>
<a href="https://encorp.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/encorp-logo-white.svg">
    <img alt="encorp.ai" src="brand/encorp-logo.svg" height="28">
  </picture>
</a>

DeployNow is built by [encorp.ai](https://encorp.ai)

</div>
