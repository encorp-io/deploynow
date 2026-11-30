---
title: Variables and secrets
summary: Plain values, encrypted secrets and Vault references, and how they reach a container or a compose file.
icon: key-round
order: 4
---

All configuration of an app lives in its **Environment** tab, never in the image. There are three kinds of value:

| Kind | Stored as | Shown |
|---|---|---|
| **Plain** | Text | As typed |
| **Secret** | Encrypted in the database (AES-256-GCM) | Never sent back to the browser; masked as `***` in deploy logs. An admin can reveal one with a fresh 2FA code, which is audited. |
| **Vault** | A reference like `secret/myapp#DB_PASSWORD` | Read from HashiCorp Vault at every deploy (set Vault up under **Settings**). |

**Import .env** pastes a whole file at once. Names containing `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` or `PRIVATE`, or ending in `_KEY`, are marked as secrets automatically; you can change the kind of each row before saving.

Changes apply on the next deploy.

## How the values reach the app

- **Image and Dockerfile apps:** every variable becomes an environment variable of the container.
- **Compose apps:** the variables are used for `${NAME}` substitution in the compose file, and are also written to `.env` next to the compose file right before `docker compose up`. Load them all into a service with `env_file: .env`, or pick single ones with `environment: { DATABASE_URL: "${DATABASE_URL}" }`. The rendered compose file that DeployNow stores never contains the values.

The `.env` file only exists while the deployment runs, and decrypted values are never in the build context. If the repository has its own `.env`, it is kept and DeployNow's values are appended, so they win.

## Good practice

- Keep a `.env.example` in the repository listing every variable with a placeholder.
- Give secrets names that say so (`STRIPE_SECRET_KEY`, `DB_PASSWORD`) so they are encrypted automatically on import.
- Values only needed at build time and public (`NEXT_PUBLIC_*`, `VITE_*`) belong in the CI build, not in DeployNow.

> If `AUTH_SECRET` of the DeployNow installation changes, stored secrets can't be decrypted. A deploy then stops and asks you to enter them again.
