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

## Private Git repositories

Git apps (https only) fetch private repositories with a **Git account**: a token for GitHub, GitLab, Bitbucket or your own Git server. Git accounts are separate from registry logins, because a token that pulls images (`read:packages`) usually can't read code. Add shared ones under **Settings → Git accounts** (admins, or project admins for their project) and your own under **Account → My Git accounts**.

For a fetch, DeployNow tries in order: the account picked on the app's **Settings** tab, the project's shared accounts for the repository's host, the instance-wide ones, the GitHub token in **Settings → Registries** (GitHub only), and finally no token (public repositories). A token is only ever sent to its own account's host, passed to git through its environment, never in the URL. Personal accounts are used only when picked on an app.

The token only needs to read the repository:

- **GitHub, fine-grained token:** **Resource owner** = the organization that owns the repository, the repository selected (or All repositories), **Repository permissions → Contents: Read-only**, and the organization's approval if it requires one.
- **GitHub, classic token:** the `repo` scope, and **Configure SSO → Authorize** if the organization uses SAML SSO.
- **GitLab:** an access token with `read_repository` (user name `oauth2`). **Bitbucket:** an access token with Repositories: Read (user name `x-token-auth`).

When a token can't read a repository, GitHub's git answers `403 Write access to repository not granted`, even though nothing is written. DeployNow asks GitHub's API why and says so in the deployment log: the token type and scopes, a missing SSO authorization, an organization policy, or that the repository isn't selected. **Check access** on the app's Settings tab, or **Test** on a Git account with a repository, runs the same check without deploying.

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
