# Skills for AI coding agents

## deploynow-ready

[`deploynow-ready/SKILL.md`](deploynow-ready/SKILL.md) teaches Claude (and other agents that read skills) to make any repository deployable with DeployNow: a production `Dockerfile`, a GitHub Actions workflow that builds a multi-arch image to GHCR (and can trigger a DeployNow deploy), a DeployNow-friendly `docker-compose.yml`, `.env.example`, a health endpoint and a `DEPLOY.md`.

**Claude Code**, for all your projects:

```bash
mkdir -p ~/.claude/skills/deploynow-ready && curl -fsSL https://raw.githubusercontent.com/encorp-io/deploynow/main/skills/deploynow-ready/SKILL.md -o ~/.claude/skills/deploynow-ready/SKILL.md
```

Use `.claude/skills/` inside a repository instead to share it with everyone working on that repository. Then ask: *"Make this repo DeployNow-ready."*

**Claude apps** (claude.ai, desktop): download [deploynow-ready.zip](../site/downloads/deploynow-ready.zip) and upload it under Settings → Capabilities → Skills.

**Other agents** (Cursor, Codex, Copilot, Windsurf…): paste the contents of `SKILL.md` into your rules or instructions file (`AGENTS.md`, `.cursor/rules`, …), or paste the short prompt from the website.

`SKILL.md` is generated from [`docs/guide/prepare-app.md`](../docs/guide/prepare-app.md), the same page DeployNow shows under **Guide** and gives AI assistants over MCP. Edit that page, then run `npm run guide`: it rebuilds this skill, its zip and Markdown copy in `site/downloads/`, and the plugins in [`plugins/`](../plugins).

## Plugins

- **Claude Code:** [`plugins/deploynow`](../plugins/deploynow) (skill, `/deploynow:prepare`, `/deploynow:deploy`, MCP connection through `DEPLOYNOW_URL`). Install with `/plugin marketplace add encorp-io/deploynow` and `/plugin install deploynow@deploynow`.
- **OpenAI Codex:** [`plugins/deploynow-codex`](../plugins/deploynow-codex) (skill, `AGENTS.md`, `config.toml`).

Each DeployNow also offers both under **Guide → Prepare an app with AI**, with its own address filled in.
