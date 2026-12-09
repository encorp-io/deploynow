/**
 * What still stands between an app and a working deploy, for an agent to tell
 * the person: variables and secrets the app expects but doesn't have yet,
 * images DeployNow can't pull, domains that can't route. DNS and certificates
 * are warnings: a deploy can go ahead while DNS propagates, and Let's Encrypt
 * retries once it does.
 */
import type { Application, Domain, Endpoint, Environment } from "@prisma/client";
import { prisma } from "../prisma";
import { readStoredEnv } from "../apps/env";
import { appPullContext } from "../registryAuth";
import { appGitContext } from "../gitAccounts";
import { checkSource, defaultDeps, parseSourceInfo, sourceKey, type CheckDeps, type SourceInfo } from "./sourceCheck";
import { defaultDomainDeps, domainState, type DomainDeps } from "./domainCheck";
import { parseJson, type SecretKey } from "./requests";
import type { SourceType } from "../apps/config";

export type MissingKind = "env" | "secret" | "domain" | "registry" | "dns" | "source";

export interface Readiness {
  ready: boolean;
  missing: { kind: MissingKind; detail: string; key?: string; requestId?: string }[];
  warnings: { kind: MissingKind | "memory" | "deploy"; detail: string }[];
}

type ReadyApp = Application & { endpoint: Endpoint; environment: Environment; domains: Domain[] };

/**
 * The app's source check: the stored one while the source fields and (for Git)
 * the branch's commit are the same, otherwise a fresh one, stored when it passes.
 * If the branch can't be read right now, the stored check is used.
 */
export async function sourceInfoFor(app: ReadyApp, deps: CheckDeps = defaultDeps): Promise<{ info: SourceInfo; errors: string[]; violations: { rule: string; message: string }[] }> {
  const input = {
    sourceType: app.sourceType as SourceType,
    slug: app.slug,
    image: app.image,
    gitRepo: app.gitRepo,
    gitBranch: app.gitBranch,
    composePath: app.composePath,
    dockerfilePath: app.dockerfilePath,
    buildContext: app.buildContext,
    composeInline: app.composeInline,
  };
  const stored = parseSourceInfo(app.sourceCheck);
  if (stored && stored.sourceKey === sourceKey(input)) {
    const git = app.sourceType === "git-compose" || app.sourceType === "git-dockerfile";
    const head = git ? await deps.branchHead(app.gitRepo, app.gitBranch || "main", appGitContext(app)).catch(() => null) : null;
    if (!git || !head || head === stored.revision) return { info: stored, errors: [], violations: [] };
  }
  const res = await checkSource({ ...input, pull: appPullContext(app), git: appGitContext(app) }, deps);
  if (res.ok) await prisma.application.update({ where: { id: app.id }, data: { sourceCheck: JSON.stringify(res.info) } });
  return { info: res.info, errors: res.errors, violations: res.violations };
}

export async function appReadiness(app: ReadyApp, deps: { source?: CheckDeps; domains?: DomainDeps } = {}): Promise<Readiness> {
  const missing: Readiness["missing"] = [];
  const warnings: Readiness["warnings"] = [];
  const sourceDeps = deps.source ?? defaultDeps;

  const { info, errors, violations } = await sourceInfoFor(app, sourceDeps);
  // Repository errors are "source" even when they mention a login; registry ones are about images
  for (const e of errors) missing.push({ kind: !/repository/i.test(e) && /registry|pull|image/i.test(e) ? "registry" : "source", detail: e });
  for (const v of violations) missing.push({ kind: "source", detail: `Compose policy (${v.rule}): ${v.message}` });

  // Variables: what the app expects (.env.example, ${VAR} without a default) against what is set
  const env = new Map(readStoredEnv(app.env).map((e) => [e.key, e]));
  const open = await prisma.agentRequest.findMany({ where: { applicationId: app.id, kind: "env_secrets", status: "pending", expiresAt: { gt: new Date() } }, select: { id: true, payload: true } });
  const requested = new Map<string, string>();
  for (const r of open) for (const k of parseJson<{ keys?: SecretKey[] }>(r.payload, {}).keys ?? []) requested.set(k.key, r.id);
  for (const e of info.expectedEnv) {
    if (e.hasDefault || env.has(e.key)) continue;
    const requestId = requested.get(e.key);
    if (e.exampleValue && !requestId) {
      warnings.push({ kind: "env", detail: `${e.key} isn't set; .env.example has a value for it, which DeployNow doesn't apply. Set it with set_app_env unless the app has its own default` });
      continue;
    }
    missing.push({
      kind: e.secretGuess ? "secret" : "env",
      key: e.key,
      detail: requestId
        ? `${e.key} is waiting for a person to fill it in (request ${requestId})`
        : e.secretGuess
          ? `${e.key} looks like a secret: ask the person for it with request_env_secrets`
          : `${e.key} isn't set: set it with set_app_env`,
      ...(requestId ? { requestId } : {}),
    });
  }

  // Images: can DeployNow pull them? (Stored checks are from creation; logins may have changed since.)
  if (!errors.length) {
    for (const image of info.images.slice(0, 10)) {
      try {
        if (!(await sourceDeps.imageExists(image, appPullContext(app)))) missing.push({ kind: "registry", detail: `${image} isn't in its registry` });
      } catch (err) {
        const msg = (err as Error).message;
        missing.push({
          kind: "registry",
          detail: /401|403|denied|unauthori[sz]ed/i.test(msg) ? `DeployNow can't pull ${image}: add a registry login (request_registry_login) or pick one (update_app_source registryLoginId)` : `Couldn't check ${image}: ${msg.slice(0, 160)}`,
        });
      }
    }
  }

  // Domains
  const routed = app.domains.filter((d) => !d.redirectTo);
  if (!app.domains.length && Object.keys(info.exposedPorts).length) {
    warnings.push({ kind: "domain", detail: "The app listens on a port but has no domain; add one with add_domain if people should reach it" });
  }
  if (app.domains.length && app.endpoint.proxyMode === "none") {
    missing.push({ kind: "domain", detail: `${app.endpoint.name} has no edge proxy, so domains can't route: a person sets it up under Endpoints → ${app.endpoint.name}` });
  }
  const isCompose = app.sourceType === "compose" || app.sourceType === "git-compose";
  for (const d of routed) {
    if (isCompose && info.services.length > 1 && !d.service) missing.push({ kind: "domain", detail: `${d.host} doesn't say which service gets the traffic` });
    if (isCompose && d.service && info.services.length && !info.services.includes(d.service)) missing.push({ kind: "domain", detail: `${d.host} routes to service ${d.service}, which isn't in the compose file` });
  }
  const deployed = !!app.currentDeploymentId;
  for (const d of app.domains.slice(0, 10)) {
    const s = await domainState(d.host, app.endpoint, { https: d.https, since: d.createdAt, deployed }, deps.domains ?? defaultDomainDeps);
    if (s.dns.ok === false) warnings.push({ kind: "dns", detail: `${d.host}: ${s.dns.note ?? "DNS doesn't point at the server"}${s.dns.expected ? ` (needs ${s.dns.expected})` : ""}` });
    if (s.certificate === "failed") warnings.push({ kind: "dns", detail: `${d.host}: no certificate yet; check DNS and that ports 80 and 443 reach the server` });
  }

  if (await prisma.deployment.findFirst({ where: { applicationId: app.id, status: { in: ["queued", "running"] } }, select: { id: true } })) {
    warnings.push({ kind: "deploy", detail: "A deployment is already queued or running" });
  }
  return { ready: missing.length === 0, missing, warnings };
}
