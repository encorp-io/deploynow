# DeployNow guide

The same pages are in DeployNow under **Guide**, and AI assistants get them through DeployNow's MCP server and the deploynow-ready skill. Edit them here, then run `npm run guide`.

- [How DeployNow works](how-it-works.md): Endpoints, projects, environments and apps, and what happens when you press Deploy.
- [Make an app deployable](prepare-app.md): What a repository needs before DeployNow can build, run and update it. Your AI assistant gets this same page.
- [Deploys and rollbacks](deploys.md): Zero-downtime switches, health checks, logs, rollbacks, build servers and pull request previews.
- [Variables and secrets](environment.md): Plain values, encrypted secrets and Vault references, and how they reach a container or a compose file.
- [Domains and HTTPS](domains.md): The edge proxy, DNS, ports, paths, redirects and password protection.
- [Data, volumes and backups](data-backups.md): Where data lives between deploys, and how DeployNow backs it up and restores it.
- [Images, registries and updates](updates.md): Private registries, push-to-deploy, auto-update with rollback and the update check.
- [Monitoring and day-to-day work](operate.md): Logs, the console, usage charts, alerts, uptime checks and scheduled tasks.
- [AI assistants, API and CLI](automation.md): Connect Claude, ChatGPT or Codex, use API tokens, the CLI and the DeployNow plugin.
