---
title: Domains and HTTPS
summary: The edge proxy, DNS, ports, paths, redirects and password protection.
icon: globe
order: 5
---

Web traffic reaches your apps through an **edge proxy** (Traefik) on ports 80 and 443 of each endpoint. You never publish an app's port on the host for this.

## Set up the proxy once per endpoint

On the endpoint's page, choose:

- **Managed:** DeployNow runs Traefik (`deploynow-traefik`) with Let's Encrypt certificates (HTTP challenge).
- **Use existing Traefik:** if Traefik already runs there (for example Dokploy's), DeployNow attaches apps to its network instead. This is how you move apps off Dokploy one at a time.

## Add a domain

1. Point the domain's DNS (an `A` or `AAAA` record) at the endpoint's public IP.
2. On the app's **Domains** tab, add the host, an optional path, and the **port the app listens on inside the container**. For compose apps, also pick the **service** that receives the traffic.
3. Deploy. HTTPS is on by default, with a redirect from HTTP. The certificate is issued on the first request.

A domain can instead **redirect** to another address (for example `www.example.com` → `example.com`, keeping the path), or ask for a **username and password** (basic auth) before anyone reaches the app.

## Rules

- One host and path belongs to one project. DeployNow's own domain can never be claimed by an app.
- The app must listen on `0.0.0.0` inside the container, on the port you entered.
- Compose files must not carry their own `traefik.*` labels: DeployNow writes them from the Domains tab.

## Published ports

For things that aren't HTTP (a game server, SMTP, a database you want to reach from outside), image and Dockerfile apps can publish a host port on the **Settings** tab. Apps with published ports stop the old container before starting the new one, so their deploys have a short gap.
