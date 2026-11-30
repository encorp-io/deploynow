---
title: How DeployNow works
summary: Endpoints, projects, environments and apps, and what happens when you press Deploy.
icon: compass
order: 1
---

DeployNow runs your apps as Docker containers on machines you own. There is no build service in the cloud and no lock-in: every app is a container image or a compose file, and everything DeployNow does with it is something you could do with `docker` and `docker compose` by hand.

## The building blocks

| Thing | What it is |
|---|---|
| **Endpoint** | A machine with Docker. The local one (where DeployNow runs), a remote Docker API, or a machine behind NAT running the small DeployNow agent. |
| **Project** | A group of apps that belong together, like `shop` or `crm`. Access can be granted per project. |
| **Environment** | A stage inside a project: `production` is created for you; add `staging`, `dev` and so on. Each has a default endpoint. |
| **App** | One deployable thing in an environment: a single container or a whole compose stack. |
| **Deployment** | One run of an app: who started it, the commit, the image digest, the log and the result. |

## Four kinds of app

| Source | What DeployNow does | Pick it when |
|---|---|---|
| **Image** | Pulls the image (GHCR, Docker Hub or any registry) and runs one container. | CI already builds an image. This is the fastest and most reliable option. |
| **Dockerfile from Git** | Clones the branch, runs `docker build` on the endpoint (or a build server), runs the result. | A single service with a `Dockerfile`, and no CI. |
| **docker-compose from Git** | Clones the branch, runs `docker compose build` and `up`. | Several services (app + database + worker) kept in the repository. |
| **docker-compose file** | The same, from a compose file pasted into DeployNow. | Third-party software, or a stack that has no repository. |

DeployNow does not guess how to build your code: an app needs a `Dockerfile`, a published image or a compose file. See [Make an app deployable](/guide/prepare-app) for exactly what that means, or ask your AI assistant to do it for you.

## What a deploy does

1. **Prepare.** Clone the repository (Git apps), pull the image with the right registry login, or build it.
2. **Configure.** Decrypt the app's variables and secrets, read Vault references, and hand them to the container (or to compose through `.env`).
3. **Route.** If the app has domains, add the routing labels for the edge proxy (Traefik) and attach the app to the proxy network.
4. **Start.** Start the new container(s) and wait until they are healthy.
5. **Switch.** Stop and remove what ran before. If the new version never became healthy, the old one keeps running (or is started again) and the deployment is marked failed.

Every deployment is recorded with its full log, and any successful one can be rolled back to in one click. See [Deploys and rollbacks](/guide/deploys).

## Networking

- Single-container apps in the same project environment share a Docker network (`dn-<project>-<environment>`) and reach each other by their Docker name.
- Services inside a compose app reach each other by service name, as in any compose file.
- Nothing is published on the host unless you ask for it. Web traffic comes in through the edge proxy on ports 80 and 443, routed by the domains you add. See [Domains and HTTPS](/guide/domains).

## Who can do what

| Role | Can |
|---|---|
| Viewer | See projects, apps, deployments and domains |
| Operator | Viewer, plus deploy, cancel, roll back, read logs and run backups and tasks |
| Admin | Operator, plus create and change apps, variables, domains and webhooks |
| Owner | Everything, including people and instance settings |

Roles can be instance-wide or limited to one project or endpoint (**Team**).
