---
title: Deploys and rollbacks
summary: Zero-downtime switches, health checks, logs, rollbacks, build servers and pull request previews.
icon: rocket
order: 3
---

Press **Deploy** on an app (or call the API, the CLI or an AI assistant) and DeployNow queues a deployment. You can follow its log live on the **Deployments** tab and cancel it while it runs.

## Zero-downtime switches

- **Single-container apps with no published host ports and no volumes** start the new container next to the old one, wait until it is healthy and only then stop the old one. The edge proxy always has a backend, so there is no downtime.
- **Apps with published host ports or volumes** can't run two copies at once, so the old container stops first. If the new one fails, the old one is started again.
- **Compose apps** run `docker compose up -d --wait`: compose replaces the services that changed and waits for their health checks.

"Healthy" means the container's Docker `HEALTHCHECK` passes. A container without a health check counts as ready once it has stayed up for a few seconds without restarting, which is why a real health check makes deploys much safer. See [Make an app deployable](/guide/prepare-app#step-7-health-endpoint).

## When a deploy fails

The deployment is marked failed, the log shows the step and the last lines the container printed, and the previous version keeps serving. Notifications (Slack, Discord, Telegram, webhooks under **Settings**) tell you about failed and successful deploys.

## Rollbacks

Every successful deployment can be rolled back to in one click (**Deployments** tab). A rollback reuses that deployment's exact image (by digest) and the environment variables it ran with. The last five built images of each app are kept for this.

## Building somewhere else

Git apps build on the endpoint they run on by default. On the app's **Settings** tab you can pick a **build server** (another endpoint) and a **registry** to push the result to; the target endpoint then only pulls the finished image. Use this to keep heavy builds off a small production machine.

## Pull request previews

For Git apps, turn on **previews** and set a preview domain such as `preview.example.com` (with a wildcard DNS record `*.preview.example.com`). Each open pull request then gets its own copy of the app at `pr-<number>.preview.example.com`, deployed from the PR branch through the GitHub webhook, and removed when the PR closes.

## Templates and existing containers

- **Templates** create ready apps (Postgres, Redis, n8n, Uptime Kuma and others) with generated passwords stored as secrets and a matching backup policy.
- Containers that ran before DeployNow show up under **Projects → Not managed by DeployNow**. A compose stack can be **adopted** as an app, keeping its containers and volumes.
