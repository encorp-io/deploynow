# DeployNow plugin for Claude Code

Version 1.2.0. Teaches Claude to prepare any repository for [DeployNow](https://deploynow.encorp.ai) and to deploy it.

| Part | What it does |
|---|---|
| `deploynow-ready` skill | Adds a production Dockerfile, a GitHub Actions workflow that publishes a multi-arch image to GHCR, a DeployNow-ready docker-compose.yml, .env.example, a health endpoint and DEPLOY.md. Claude uses it when you say *"prepare this app for DeployNow"*. |
| `/deploynow:prepare` | Runs the skill on the current repository. |
| `/deploynow:deploy` | Deploys the app with DeployNow and follows the deployment. |
| MCP connection | DeployNow's tools: apps, deployments, logs, metrics, backups, tasks. |

## Install

Unzip the download, then inside Claude Code:

```
/plugin marketplace add <path to the unzipped folder>
/plugin install deploynow@deploynow
```

Or from the public repository: `/plugin marketplace add encorp-io/deploynow`, then the same install command.

## Connection

The plugin connects Claude Code to your DeployNow through `$DEPLOYNOW_URL/mcp`. Set `DEPLOYNOW_URL` (for example `export DEPLOYNOW_URL=https://deploynow.example.com`) before starting Claude Code, or download the plugin from your own DeployNow (**Guide → Prepare an app with AI**), which has the address filled in.

## Claude apps (claude.ai, desktop)

Upload `skills/deploynow-ready` as a zip under Settings → Capabilities → Skills, and add `${DEPLOYNOW_URL}/mcp` as a custom connector under Settings → Connectors.

The instructions match the DeployNow guide: https://github.com/encorp-io/deploynow/blob/main/docs/guide/prepare-app.md
