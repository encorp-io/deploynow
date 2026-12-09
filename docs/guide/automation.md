---
title: AI assistants, API and CLI
summary: Connect Claude, ChatGPT or Codex, use API tokens, the CLI and the DeployNow plugin.
icon: sparkles
order: 9
---

## AI assistants (MCP)

DeployNow has a built-in MCP server at `{{DEPLOYNOW_URL}}/mcp`. Add it as a custom connector in Claude, ChatGPT or any MCP client; you sign in and choose what it may do (read, operate or admin, never more than your own role). Connections are listed under **Account → AI connections**.

Once connected, an assistant can list apps and containers, read logs and metrics, deploy, roll back, run backups and tasks, and set variables, with the same permission checks and audit log as the UI. It can never delete a project, app, volume or database, reveal or receive a secret, open a shell or restore backups.

When you connect, you can also limit the connection to **some projects**. It then only sees and changes those projects (and the ones it creates itself), and can't read container logs, the audit log or tasks elsewhere. You can change the limit later under **Account → AI connections → Projects**.

## Setting up a new service with an assistant

An operator's connection can take a service from a repository to a running app with a domain and backups. The assistant does the work, and you only do two things: type secrets into DeployNow, and approve the steps that can't be undone.

1. **`create_project`** and **`create_environment`**, if the project doesn't exist yet. Both are safe to repeat.
2. **`create_app`** from an image, a Dockerfile or a compose file in Git. Before it creates anything, DeployNow reads the repository: the branch, the compose file and its policy (no host ports, host paths or privileged settings), the images, the variables in `.env.example`, and the databases it can back up. `dry_run` shows the result without creating the app. Calling it again with the same app returns the existing one.
3. **`set_app_env`** sets plain values only. It refuses anything that looks like a secret.
4. **`request_env_secrets`** returns a link for you. Open it, type the values (or let DeployNow generate random ones, shown to you once), and save. The assistant only learns which names are filled in, through `get_secret_request`.
5. **`request_registry_login`** works the same way when the image is private: you add the registry token in DeployNow.
6. **`add_domain`** adds the domain and says which DNS record it needs. **`check_domain`** shows whether DNS points at the server and whether the certificate is issued.
7. **`create_backup_policy`** backs up the databases and volumes of the app to a destination that an admin set up. Storage keys always stay in **Backups → Destinations**.
8. **`get_app_readiness`** lists what is still missing, then **`deploy_app`**. The first deploy of an app, removing a domain and removing a backup policy return a link where you confirm or reject the step. The assistant follows it with `get_confirmation`.

Limits keep a runaway assistant in check: each connection may create **5 apps a day** (`MCP_MAX_APPS_PER_DAY`, 0 for no limit), and `create_app` warns when the machine has less than 1 GB of free memory (`MCP_LOW_MEMORY_MB`). `deploy_app` refuses an app that isn't ready; only an admin may pass `force`. Secret values can't be sent through any tool; an admin can allow it with `MCP_ALLOW_SECRET_VALUES=true`, which we don't recommend.

Every action is in the audit log with its input (never a secret value), and each project has a **What the agent did** page (**Projects → project → What the agent did**) with the actions, the requests waiting for you and the ones already answered.

It can also **prepare an app for DeployNow**: say *"prepare this app for deploy in DeployNow"* and the assistant fetches DeployNow's requirements ([Make an app deployable](/guide/prepare-app)) through the `prepare_app_for_deploynow` prompt or tool, then adds the Dockerfile, CI workflow, compose file and `.env.example` to your repository.

## The DeployNow plugin

For coding agents that work in your repository, download the plugin from **Guide → Prepare an app with AI**:

- **Claude Code:** a plugin with the `deploynow-ready` skill and this DeployNow's MCP connector already configured.
- **OpenAI Codex:** the same skill, an `AGENTS.md` section and the MCP entry for `~/.codex/config.toml`.

Both carry the same instructions as this guide, so they stay in sync with your DeployNow version.

## API tokens and the CLI

Create a token under **Account → API tokens** with a scope capped at your own role and an expiry, and send it as `Authorization: Bearer dn_...`. The API is described at `/api/openapi.json`.

The `deploynow` CLI (in the repository's `cli/` folder, Node 20 or later) wraps it:

```bash
deploynow login --url {{DEPLOYNOW_URL}} --token dn_...
deploynow apps
deploynow deploy shop/production/web      # streams the log
deploynow rollback shop/production/web <deployment-id>
```
