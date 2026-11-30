# DeployNow for OpenAI Codex and ChatGPT

Version 1.1.0. Teaches Codex to prepare any repository for [DeployNow](https://deploynow.encorp.ai) and, with the MCP connection, to deploy it.

## 1. Skill

Copy the skill to Codex's skills folder:

```bash
mkdir -p ~/.codex/skills && cp -R skills/deploynow-ready ~/.codex/skills/
```

Then ask Codex: *"prepare this app for DeployNow"*.

## 2. AGENTS.md (optional)

For a repository that should always deploy with DeployNow, append `AGENTS.md` from this bundle to the repository's `AGENTS.md`. It holds the same instructions, for agents that don't load skills.

## 3. Connect Codex to DeployNow (MCP)

```bash
codex mcp add deploynow --url https://deploynow.example.com/mcp
codex mcp login deploynow
```

`login` opens a browser to sign in to DeployNow and choose what Codex may do. Or copy `config.toml` into `~/.codex/config.toml`. Replace `https://deploynow.example.com` with your DeployNow's address, or download this bundle from your DeployNow (**Guide → Prepare an app with AI**) to get it filled in.

## ChatGPT

In ChatGPT, turn on developer mode (Settings → Apps & Connectors → Advanced), create a connector with the URL `https://deploynow.example.com/mcp` and sign in. Then ask *"prepare this app for DeployNow"* or *"deploy shop to production"*.

The instructions match the DeployNow guide: https://github.com/encorp-io/deploynow/blob/main/docs/guide/prepare-app.md
