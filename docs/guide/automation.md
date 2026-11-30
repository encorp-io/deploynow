---
title: AI assistants, API and CLI
summary: Connect Claude, ChatGPT or Codex, use API tokens, the CLI and the DeployNow plugin.
icon: sparkles
order: 9
---

## AI assistants (MCP)

DeployNow has a built-in MCP server at `{{DEPLOYNOW_URL}}/mcp`. Add it as a custom connector in Claude, ChatGPT or any MCP client; you sign in and choose what it may do (read, operate or admin, never more than your own role). Connections are listed under **Account → AI connections**.

Once connected, an assistant can list apps and containers, read logs and metrics, deploy, roll back, run backups and tasks, and set variables, with the same permission checks and audit log as the UI. It can never delete anything, reveal secrets, open a shell or restore backups.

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
