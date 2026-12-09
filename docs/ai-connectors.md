# AI connectors (MCP)

DeployNow has a built-in [MCP](https://modelcontextprotocol.io) server, so you can manage it from Claude, ChatGPT, Cursor, Claude Code or any other app that supports remote MCP connectors. The app signs in with OAuth: you approve it once in DeployNow and choose what it may do.

## Connect an app

1. In DeployNow, open **Account → AI connections** and copy the address. It is your DeployNow address followed by `/mcp`, for example `https://deploy.example.com/mcp`.
2. Add it as a custom connector (menu names change between app versions):
   - **Claude** (claude.ai or the desktop app): Settings → Connectors → Add custom connector. Paste the address; leave the OAuth client fields empty.
   - **ChatGPT**: Settings → Apps & Connectors → Advanced → Developer mode, then Create. Paste the address and choose OAuth.
   - **Claude Code**: `claude mcp add --transport http deploynow https://deploy.example.com/mcp`, then `/mcp` to sign in.
   - **Cursor / VS Code**: add a server with `"url": "https://deploy.example.com/mcp"`.
3. The app opens DeployNow. Sign in if asked, pick **Read only**, **Operate** or **Admin**, and click **Allow**.

DeployNow must be reachable from the internet over HTTPS with a certificate the app trusts, because Claude and ChatGPT call it from their servers. Set the domain under Settings (or `NEXTAUTH_URL`) first: the OAuth issuer and the `/mcp` address are built from it, and connections made under an old domain have to be made again after it changes.

## What a connection can do

A connection acts as you, capped at the level you picked, and never above your own role (per-project and per-endpoint roles are capped the same way).

| Level | Tools |
|---|---|
| Read only | `prepare_app_for_deploynow`, `get_guide`, `list_endpoints`, `list_containers`, `inspect_container`, `container_stats`, `host_metrics`, `list_projects`, `get_app`, `list_deployments`, `get_monitoring` |
| Operate | the above, plus `container_logs`, `control_container` (start, stop, restart, pause, kill), `deploy_app`, `get_deployment` (with its log), `rollback_app`, `cancel_deployment`, `list_backup_policies`, `list_backup_runs`, `get_backup_run`, `run_backup`, `list_tasks`, `run_task`, `list_activity`, and setting up new services: `create_project`, `create_environment`, `create_app`, `update_app_source`, `set_app_env` (plain values), `request_env_secrets`, `get_secret_request`, `get_app_readiness`, `get_confirmation`, `list_registry_logins`, `request_registry_login`, `list_git_accounts`, `check_git_access`, `add_domain`, `check_domain`, `remove_domain`, `list_backup_destinations`, `create_backup_policy`, `delete_backup_policy` |
| Admin | the same tools; an admin may also pass `force` to `deploy_app` |

Each tool calls the same API route the UI uses, so it gets the same permission checks and audit events.

### Preparing an app and reading the guide

Say *"prepare this app for deploy in DeployNow"* in a chat or coding agent that has DeployNow connected. The assistant fetches DeployNow's requirements (Dockerfile, health check, CI image build, compose rules, `.env.example`, `DEPLOY.md`) and works through them in your repository. They come from [the guide](guide/prepare-app.md), with this server's address filled in, and are offered three ways so every client finds them:

- the **prompt** `prepare_app_for_deploynow` (clients that show MCP prompts list it as a command), with an optional `notes` argument,
- the **tool** `prepare_app_for_deploynow`, which the server instructions tell the assistant to call first,
- the **resources** `deploynow://guide/<topic>`, one per guide page; `get_guide` reads the same pages as a tool.

For coding agents there is also a plugin: **Guide → Prepare an app with AI** downloads it for Claude Code (skill, `/deploynow:prepare`, `/deploynow:deploy` and this server's MCP connection) or OpenAI Codex (skill, `AGENTS.md` and the `config.toml` entry). The public copies are in [`plugins/`](../plugins), and this repository is a Claude Code marketplace: `/plugin marketplace add encorp-io/deploynow`, then `/plugin install deploynow@deploynow` (set `DEPLOYNOW_URL` for the connection).

### Secrets, confirmations and limits

No tool accepts or returns a secret value. `set_app_env` refuses names and values that look like secrets (the same rules as **Import .env**, plus URLs with a password, private keys and JWTs); `MCP_ALLOW_SECRET_VALUES=true` turns that off for an instance that wants it. Instead, `request_env_secrets` and `request_registry_login` create a request with a link (`/agent/requests/<id>`): the person opens it in DeployNow, types the values (or lets DeployNow generate them) with a fresh 2FA code if they use 2FA, and the agent only learns which names are filled in.

The first deploy of an app, `remove_domain` and `delete_backup_policy` don't run at once: they return `{confirmationRequired: true, url}`, and run when the person confirms on that page. Requests expire after 24 hours, and a connection may have 25 open at a time.

`create_app` checks the source before it creates anything (branch, compose file and policy, images, `.env.example`, databases) and has `dry_run`; creating projects, environments, apps, domains and policies is idempotent. Each connection may create `MCP_MAX_APPS_PER_DAY` apps a day (default 5, 0 for no limit), and `create_app` warns when the endpoint has less than `MCP_LOW_MEMORY_MB` (default 1024) of free memory. `deploy_app` refuses an app that `get_app_readiness` says isn't ready.

A connection can be limited to some projects on the consent screen, or later under **Account → AI connections → Projects**. It then sees and changes only those projects and the ones it creates, and can't use container logs or control, the audit log or tasks. Each project's **What the agent did** page lists what its connections did and the requests waiting for a person.

Never available to an AI app: deleting projects, apps, environments, volumes or databases, revealing secret values, turning off the compose policy, the container console, restores, recovery kits, and changing users, SSO, tokens or instance settings. Secret values are write-only, and `inspect_container` hides every environment variable value.

## Audit and revocation

Every tool call is in the audit log as `mcp.tool_call`, naming you and the app ("ran deploy_app via Claude"), with the arguments (secret values redacted). Connecting, declining and disconnecting are logged as `oauth.authorize`, `oauth.deny` and `oauth.revoke`.

**Account → AI connections** lists your connected apps with their level and last use. **Disconnect** ends a connection at once. Disabling a user ends all of their connections.

## How it works

- Streamable HTTP MCP endpoint at `/mcp`. It is stateless and answers with JSON; there is no server-initiated stream.
- OAuth 2.1 authorization server, discovered from `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`:
  - dynamic client registration (RFC 7591) at `/api/oauth/register`, open by design because nothing is granted until a person approves; at most 30 registrations per IP per hour, and clients nobody approved are cleared after a day
  - authorization code flow with PKCE (S256 only), consent at `/oauth/authorize`, `iss` in the response (RFC 9207)
  - access tokens (`dno_…`, 1 hour) bound to the `/mcp` resource (RFC 8707) and refused by the rest of the API
  - refresh tokens (`dnr_…`, 30 days) rotated on every use; reusing an old refresh token or authorization code ends all of that connection's tokens
  - revocation (RFC 7009) at `/api/oauth/revoke`
  - only token hashes are stored
- Scopes: `read`, `operate`, `admin`. The person's choice on the consent screen decides; the scope the app asks for only preselects it.
- A personal API token (`Authorization: Bearer dn_…`) also works at `/mcp`, for clients that take a header instead of OAuth.
- Set `DEPLOYNOW_MCP=off` to turn all of this off.
