---
title: Data, volumes and backups
summary: Where data lives between deploys, and how DeployNow backs it up and restores it.
icon: database
order: 6
---

Containers are replaced on every deploy. Anything that must survive goes in a **named volume**.

## Volumes

- **Image and Dockerfile apps:** add volumes on the app's **Settings** tab, as a name and a path in the container. The Docker volume is called `dn-<app>-<name>`.
- **Compose apps:** declare named volumes in the compose file (`db-data:/var/lib/postgresql/data` plus a top-level `volumes:` entry). Compose names them `<app>_<name>`.
- Bind mounts of host paths (`./data:/data`, `/srv/data:/data`) are refused in compose files, so apps stay portable between machines and can't read the host.

## Backups

Backups use [restic](https://restic.net): encrypted on the machine before upload, to any S3-compatible storage (Cloudflare R2, AWS S3, Backblaze B2 and others).

1. **Backups → Destinations:** add a bucket and its keys.
2. **Backups → Policies:** pick what to back up, a cron schedule and how many daily, weekly and monthly snapshots to keep. Sources can be:
   - a whole **app** (its volumes and databases),
   - **volumes**, live or with their containers stopped for the copy,
   - **databases** (Postgres, MySQL/MariaDB, MongoDB, Redis), dumped with the database's own tool inside its container,
   - **host folders**, or **DeployNow itself**.
3. Keep the **recovery kit** shown when a repository is created somewhere offline. Without it, encrypted backups can't be read.

Restore a snapshot to the original place, a new volume, a folder or a running database container. A restore asks for a fresh 2FA code and is audited. Once a month a **restore drill** restores the latest snapshots into scratch space and checks them.
