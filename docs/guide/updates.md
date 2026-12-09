---
title: Images, registries and updates
summary: Private registries, push-to-deploy, auto-update with rollback and the update check.
icon: refresh-cw
order: 7
---

## Registry logins

Private images (and private base images in builds) need a registry login. For each registry host, DeployNow uses the first of:

1. the registry the app pushes its builds to,
2. the login picked on the app's **Settings** tab,
3. a shared login limited to the app's project,
4. a shared login for the whole instance (**Settings → Registries**).

Personal logins (**Account → My registry logins**) are only used when picked on an app, so an app never starts using someone's own credentials because of who clicked Deploy. For GHCR, use a GitHub token with `read:packages`.

Private Git repositories (https only) use a GitHub token, passed to git through its environment, never in the URL. DeployNow tries the token in **Settings → GitHub** first, then the `ghcr.io` logins the app may use (in the order above), and stops at the first one GitHub accepts. Tokens are only sent to github.com and the hosts in `GITHUB_HOSTS`.

The token only needs to read the repository. A fine-grained token needs the repository's owner (for example your organization) as **Resource owner**, the repository selected, **Repository permissions → Contents: Read-only**, and the organization's approval if it requires one. A classic token needs the `repo` scope, and **Configure SSO → Authorize** if the organization uses SAML SSO. When a token can't read the repository, GitHub answers `403 Write access to repository not granted` even though nothing is written; the deployment log says which tokens were tried.

## Ways to roll out a new version

| How | For | What happens |
|---|---|---|
| **Deploy** button, API, CLI or AI assistant | Any app | Deploys now. |
| **Push to deploy** (GitHub webhook) | Git apps | A push to the app's branch deploys. The webhook URL and secret are on the app's **Settings** tab; the signature is checked. |
| **CI deploy job** | Image apps | The workflow calls `POST /api/apps/<id>/deploy` with an API token after publishing the image. |
| **Auto-update** | Every kind | DeployNow checks on a schedule and deploys on its own. |

## Auto-update

Turn it on in the app's **Settings** tab. Every few minutes (15 by default) DeployNow looks for:

- a new commit on the branch (Git apps),
- a new digest for the image tag (image apps),
- a new digest for any image in the compose file (compose apps).

Inside the optional maintenance window it deploys the update, then checks a minute later that the containers are still up (and healthy, when they have a health check). If not, it **rolls back** to what ran before, and doesn't try that same update again until something newer comes out.

## Update check

Even with auto-update off, every app shows **Update available** when its tag points to a new image or its branch has new commits, and when the registry has a **newer tag** than the pinned one the app runs (for example `17-alpine` → `18-alpine`). A newer tag is only shown, never deployed by itself: change the image to take it.
