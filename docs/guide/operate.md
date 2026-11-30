---
title: Monitoring and day-to-day work
summary: Logs, the console, usage charts, alerts, uptime checks and scheduled tasks.
icon: activity
order: 8
---

## Logs and console

An app's **Logs** tab streams its containers' output; **Console** opens a shell in a running container (operators and above). Secret values are masked in deploy logs.

## Usage and alerts

- **Overview** shows every app's state and what needs attention. **Monitoring** shows CPU, memory, network and disk per app, service and machine, with history.
- Every minute DeployNow checks disk and memory on each machine, containers that keep restarting, agents that went offline, and failed deploys, backups and tasks. Alerts go to your notification channels once when a problem starts and once when it clears. Thresholds are under **Settings**.
- `/api/metrics` serves the same numbers in Prometheus format for Grafana.

## Uptime checks

**Uptime** checks your sites (HTTP, with an optional expected status or keyword) or services (TCP) from the DeployNow server, warns before certificates expire, and can publish a public status page.

## Scheduled tasks

**Scheduled tasks** run a shell command on a cron schedule, either inside a running container (`exec`, for example `php artisan schedule:run`) or in a one-off container from an image. Each run keeps its output and exit code, and a failure can alert. Use them instead of cron inside your app's container.
