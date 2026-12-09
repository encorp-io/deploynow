---
name: deploynow-ready
description: Prepare a repository for deployment with DeployNow. Use when the user asks to "prepare this app for DeployNow", "make this DeployNow-ready", "deploy this with DeployNow", "set up deploys", "add a Dockerfile and CI", "dockerize this app" or "ship this to my server", or wants a GitHub Actions workflow that builds a Docker image, a docker-compose.yml and a .env.example for a self-hosted DeployNow server.
---

# Make a repository DeployNow-ready

[DeployNow](https://github.com/encorp-io/deploynow) is a self-hosted deploy platform for Docker machines: it runs apps from container images, Dockerfiles or compose files, routes domains with HTTPS, keeps variables and secrets encrypted, updates apps and backs up their data.

DeployNow deploys containers. It does not guess how to build your code, so an app is ready when it has a production `Dockerfile` (or a published image) and, for more than one service, a `docker-compose.yml` that follows a few rules. This page is the full list. It is also what an AI assistant receives when you ask it to *"prepare this app for DeployNow"*, so the steps are written so that a person or an agent can follow them.

> **AI assistant:** you are preparing the repository in front of you. Add the files below so DeployNow can build, run and update the app with no manual steps, and keep the repository working exactly as before for local development. Never commit real secrets. If a file already exists, read it and improve it instead of replacing it, and say what you changed. Finish with the short report from step 9.

## Checklist

| Requirement | Why DeployNow needs it |
|---|---|
| A production **`Dockerfile`** (multi-stage, non-root, pinned base image) | DeployNow builds or pulls an image; it never runs your source directly. |
| The app listens on **`0.0.0.0`** and on a known **port** (read from `PORT`) | The edge proxy sends traffic to that port inside the container. |
| A **health endpoint** (`GET /health` → 200) and a **`HEALTHCHECK`** | Deploys wait for a healthy container before switching traffic: that is what makes them zero-downtime and lets auto-update roll back. |
| All configuration from **environment variables**, listed in **`.env.example`** | Variables and secrets are set per app in DeployNow; nothing is baked into the image. |
| Persistent data in **named volumes** | Containers are replaced on every deploy. Named volumes survive, and backups know how to copy them. |
| No host ports, host paths or privileged settings in compose | DeployNow routes domains itself and refuses compose files that reach into the host. |
| A **CI workflow** that publishes an image (recommended) | Image apps deploy fastest, roll back instantly and can update themselves. |
| A short **`DEPLOY.md`** | The next person knows the port, the variables and the DeployNow settings. |

## Step 1: Inspect the repository

Before writing anything, find out:

- The language, framework and package manager (lockfiles: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `requirements.txt`, `poetry.lock`, `uv.lock`, `go.mod`, `Cargo.lock`, `Gemfile.lock`, `composer.lock`, …).
- How the app is built and started (scripts in `package.json`, `Procfile`, `main.py`, `manage.py`, an existing `Dockerfile`, the README).
- The port it listens on, and whether it reads `PORT`. It must listen on `0.0.0.0`, not `localhost` or `127.0.0.1`.
- Every environment variable it reads (search for `process.env`, `import.meta.env`, `os.environ`, `os.getenv`, `env::var`, `ENV[`, config files, `.env` files, framework config). Note which ones are secrets (passwords, tokens, keys, connection strings).
- The services it needs: Postgres, MySQL/MariaDB, MongoDB, Redis, a queue, object storage, a worker process, a cron job.
- Where it writes files that must survive a redeploy (uploads, SQLite databases, generated data).
- The default branch and the GitHub owner and repository (`git remote -v`).

Then choose the DeployNow app type:

- **One service, nothing else to run** → an **Image** app (CI publishes the image) or **Dockerfile from Git**.
- **Several services** (app + database, a worker, a cache) → **docker-compose from Git**, with the app's image published by CI.

For a monorepo with several deployable services, make one Dockerfile per service, one image per service in CI (a matrix), and put them all in one compose file.

## Step 2: Dockerfile

- Use a multi-stage build: install and build in one stage, copy only what runs into a slim final stage.
- Pin the base image to a major version (`node:22-alpine`, `python:3.13-slim`, `golang:1.25` → `gcr.io/distroless/static`), never `latest`.
- Install dependencies from the lockfile first and copy the source after, so layers cache (`npm ci`, `pnpm install --frozen-lockfile`, `pip install -r requirements.txt`, `uv sync --frozen`, `go mod download`).
- Run as a non-root user.
- Set `ENV PORT=<port>` with the app's real port, `EXPOSE` that port, and make the app listen on `0.0.0.0:$PORT`.
- Add a `HEALTHCHECK` that calls the health endpoint with a tool that exists in the final image (`wget -qO- http://127.0.0.1:$PORT/health || exit 1` on Alpine; a tiny script in the app's language on distroless images).
- Framework hints: Next.js uses `output: "standalone"` and copies `.next/standalone`, `.next/static` and `public`. Vite, React and other static sites build in a Node stage and serve `dist/` with `nginx:alpine` or `caddy:2-alpine` on port 80 with an SPA fallback. Django, Flask and FastAPI run under `gunicorn` or `uvicorn` with workers, and run migrations in an entrypoint or a separate compose service, never at build time.
- No secrets in the image: no `.env` copied, no build arguments holding tokens. Values that are public and only known at build time (like `NEXT_PUBLIC_*` or `VITE_*`) may be build arguments.

Make sure `docker build .` would succeed: every file the Dockerfile copies exists, and the build command matches the project's scripts.

## Step 3: .dockerignore

At least: `.git`, `.github`, `node_modules`, build output folders, `.env`, `.env.*` (but keep `!.env.example`), logs, test coverage, `Dockerfile*`, `docker-compose*.yml`, editor folders and OS files.

## Step 4: GitHub Actions workflow

Create `.github/workflows/docker-publish.yml`. It builds the image on every push to the default branch and on version tags, for `linux/amd64` and `linux/arm64`, and pushes it to GitHub Container Registry (`ghcr.io/<owner>/<repo>`):

```yaml
name: Docker image

on:
  push:
    branches: [main]          # use the repository's default branch
    tags: ["v*"]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read
  packages: write

env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${{ github.repository }}

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: docker/setup-qemu-action@v4
      - uses: docker/setup-buildx-action@v4
      - name: Log in to GHCR
        if: github.event_name != 'pull_request'
        uses: docker/login-action@v4
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: meta
        uses: docker/metadata-action@v6
        with:
          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}
          tags: |
            type=raw,value=latest,enable={{is_default_branch}}
            type=sha,format=short
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=ref,event=pr
      - uses: docker/build-push-action@v7
        with:
          context: .
          platforms: linux/amd64,linux/arm64
          push: ${{ github.event_name != 'pull_request' }}
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

  deploy:
    # Optional: tell DeployNow to roll out the new image.
    # Set the secrets DEPLOYNOW_URL (https://deploynow.example.com) and DEPLOYNOW_TOKEN
    # (Account → API tokens) and the variable DEPLOYNOW_APP_ID (the app's id from its URL).
    needs: build
    if: github.event_name == 'push' && github.ref_name == github.event.repository.default_branch && vars.DEPLOYNOW_APP_ID != ''
    runs-on: ubuntu-latest
    steps:
      - name: Deploy with DeployNow
        env:
          DEPLOYNOW_URL: ${{ secrets.DEPLOYNOW_URL }}
          DEPLOYNOW_TOKEN: ${{ secrets.DEPLOYNOW_TOKEN }}
        run: |
          curl -fsS -X POST "${DEPLOYNOW_URL%/}/api/apps/${{ vars.DEPLOYNOW_APP_ID }}/deploy" \
            -H "Authorization: Bearer $DEPLOYNOW_TOKEN" \
            -H "Content-Type: application/json" -d '{}'
```

Adjust the branch and the build context. For a monorepo, add a matrix over services (`context: ./apps/<service>`, image `ghcr.io/<owner>/<repo>-<service>`). If the repository already has a workflow that builds images, extend it instead of adding a second one. The `deploy` job is optional: DeployNow's auto-update can also notice the new image by itself.

## Step 5: docker-compose.yml for DeployNow

Skip this step for a single service deployed as an Image or Dockerfile app. Otherwise DeployNow runs this file on the server, with these rules:

- The app service uses the published image, not `build:`: `image: ghcr.io/<owner>/<repo>:${IMAGE_TAG:-latest}`. (`build:` works too, but then every deploy builds on the server.)
- **Do not publish ports** (`ports:`) for web services. DeployNow's edge proxy routes the domain you add in the UI to the container. Use `expose: ["<port>"]` instead. Databases never get `ports:` either.
- Put `env_file: .env` on services that need configuration. DeployNow writes the app's variables and secrets to `.env` next to the compose file right before `up`, and also uses them for `${NAME}` substitution, so use `${NAME}` for values shared between services (for example the database password).
- Persistent data goes in **named volumes** (`db-data:/var/lib/postgresql/data`, `uploads:/app/uploads`), declared under the top-level `volumes:`. Bind mounts of host paths (`./data:/data`, `/srv/x:/x`) are refused.
- Every service has `restart: unless-stopped` and, where possible, a `healthcheck`. The app `depends_on` its database with `condition: service_healthy`. DeployNow runs `docker compose up --wait`, so a service that never becomes healthy fails the deploy.
- Databases use official images pinned to a major version (`postgres:17-alpine`, `redis:7-alpine`, `mysql:8.4`, `mongo:8`).
- Run one-off migrations as a separate service (`command: <migrate command>`, `restart: "no"`) that the app depends on with `condition: service_completed_successfully`, or in the app's entrypoint, whichever the framework expects.

DeployNow refuses compose files that could take over the host (unless the administrator set `DEPLOYNOW_COMPOSE_POLICY=trusted`). Do not use:

- `privileged`, `cap_add` beyond Docker's defaults, `devices`, `security_opt` (other than `no-new-privileges`), `pid`/`ipc`/`userns_mode: host`, `network_mode: host`, `use_api_socket`
- bind mounts of host paths, including the Docker socket
- `external` volumes or networks, or volume and network `name:` values that don't start with the app's Docker name
- volume `driver_opts` or non-local volume drivers
- your own `traefik.*` labels: domains are added in DeployNow
- `include`, `extends` from another file, `build.ssh`, or `env_file`/`secrets`/`configs` paths outside the compose file's folder

Example:

```yaml
services:
  web:
    image: ghcr.io/acme/shop:${IMAGE_TAG:-latest}
    restart: unless-stopped
    env_file: .env
    environment:
      DATABASE_URL: postgres://app:${POSTGRES_PASSWORD}@db:5432/app
    expose: ["3000"]
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health"]
      interval: 15s
      timeout: 5s
      retries: 5

  db:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: app
      POSTGRES_DB: app
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - db-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  db-data:
```

If the user also wants to run it locally, add `docker-compose.override.yml` with `build: .` and `ports:` for local use only. Compose loads it automatically on a laptop, and DeployNow uses only the file it is pointed at.

## Step 6: .env.example

- One line per variable the app or the compose file reads, grouped under `#` comment headers.
- Placeholders, never real values: `POSTGRES_PASSWORD=change-me`, `API_KEY=`.
- A comment above each variable saying what it is and whether it is a secret. DeployNow's **Import .env** marks names containing `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` or `PRIVATE`, or ending in `_KEY`, as secrets automatically, so keep those words in secret names.
- Make sure `.env` is in `.gitignore`.

## Step 7: Health endpoint

For a web service without one, add `GET /health` returning `200` with a tiny JSON body (`{"status":"ok"}`), without authentication and without calling slow dependencies. Wire it into the Dockerfile `HEALTHCHECK` and the compose `healthcheck`. DeployNow waits for a healthy container before it switches traffic (a few minutes at most), and auto-update uses the same check to decide whether to roll back. A container with no health check counts as ready once it has stayed up for a few seconds.

## Step 8: DEPLOY.md

Write a short page for the people who deploy it:

1. Push to the default branch. The **Docker image** workflow publishes `ghcr.io/<owner>/<repo>:latest`.
2. If the package is private, add a registry login in DeployNow (a GitHub token with `read:packages`): **Account → My registry logins** for yourself, or **Settings → Registries** for a shared service account.
3. Create a project and an app in DeployNow: either an **Image** app with `ghcr.io/<owner>/<repo>:latest` (single service), or **docker-compose from Git** pointing at this repository and `docker-compose.yml` (several services).
4. **Environment** tab → **Import .env**, and paste a filled-in copy of `.env.example`.
5. **Domains** tab: add the domain and the container port. DeployNow gets the HTTPS certificate.
6. Optional: turn on **Auto-update** on the app's Settings tab, or push-to-deploy with the GitHub webhook (Git apps), or the workflow's deploy job (image apps).
7. Optional: add a **backup policy** for the database and volumes.

## Step 9: Check your work

- `docker build .` succeeds (run it if Docker is available).
- `docker compose config` parses the compose file (with a copy of `.env.example` as `.env`).
- The workflow YAML is valid and the image name is lowercase.
- Nothing in the diff contains a real secret.
- Then tell the user, in a few lines: which files you added or changed, the port and the health path, the variables they must fill in, and the next step in DeployNow. If you are connected to DeployNow, offer to set the app up and deploy it with its tools (step 10) once the changes are pushed and the image is published.

## Step 10: Set it up in DeployNow (when you are connected)

If the DeployNow MCP server is connected and the user agrees, set the service up yourself instead of the manual steps in DEPLOY.md. You never see or send a secret: the user types secrets into DeployNow.

1. `list_projects`; if there is no project for this app, `create_project` (and `create_environment` if it needs one besides production). `list_endpoints` gives the machine to deploy to.
2. `create_app` with `dry_run: true` and the repository, branch and compose file (or the image). Fix what it reports in the repository, push, and call it again. Then call it without `dry_run`.
3. `set_app_env` for plain values only (ports, modes, public URLs). Never put a password, token or key in it.
4. `request_env_secrets` with the names of the secrets (from `.env.example`), and ask the user to open the link and fill them in. Use `generate` for passwords the app makes up itself (database passwords, session keys). Check with `get_secret_request`.
5. If the image is private and `list_registry_logins` has none for it, `request_registry_login`, then `update_app_source` with the login's id. If the repository is private, `check_git_access` says whether a Git account can read it (`list_git_accounts` lists them); if not, ask the user to add one under **Settings → Git accounts** or **Account → My Git accounts**.
6. `add_domain` with the host and the container port, and tell the user which DNS record to create. `check_domain` shows when it is ready.
7. `list_backup_destinations`, then `create_backup_policy` for the databases and volumes, if a destination exists.
8. `get_app_readiness`. When it is ready, `deploy_app`. The first deploy returns a link: ask the user to confirm it, wait with `get_confirmation`, then follow the deployment with `get_deployment`.

Report what you created, the links the user still has to open, and the app's address.

## Deploying through the DeployNow connection

When a DeployNow MCP server is connected, follow step 10 to set the app up and deploy it with its tools: create_project, create_app (dry_run first), set_app_env for plain values, request_env_secrets for secrets (the user types them into DeployNow; no tool takes a secret value), add_domain, create_backup_policy, get_app_readiness and deploy_app. Follow deployments with get_deployment, and use container_logs when something fails.
