/**
 * MCP tools for an agent to set up a new service end to end: project,
 * environment, app from an image or Git, registry login, domain, backup policy,
 * readiness check and deploy.
 *
 * Writes still go through the same route handlers as the UI and REST API (same
 * permission checks, validation and audit). What these tools add:
 *
 *  - dry_run: validate and say what would happen, change nothing
 *  - idempotency: the same call twice returns the same object, not a copy
 *  - checking a source before it is saved (lib/agent/sourceCheck.ts)
 *  - secrets never through the agent: request_env_secrets and
 *    request_registry_login hand the person a DeployNow link; no tool accepts or
 *    returns a secret value (set_app_env refuses secret-looking values)
 *  - a person confirms the steps that can't be undone or go public: the first
 *    deploy of an app, removing a domain, removing a backup policy
 *  - a project-limited connection only reaches its projects
 *
 * Nothing here deletes a project, app, volume or database.
 */
import type { Application, Domain, Endpoint, Environment, Project } from "@prisma/client";
import { prisma } from "../prisma";
import { can, type Permission } from "../rbac";
import * as projectsRoute from "@/app/api/projects/route";
import * as projectEnvsRoute from "@/app/api/projects/[id]/environments/route";
import * as appsRoute from "@/app/api/apps/route";
import * as appRoute from "@/app/api/apps/[id]/route";
import * as deployRoute from "@/app/api/apps/[id]/deploy/route";
import * as domainsRoute from "@/app/api/apps/[id]/domains/route";
import * as policiesRoute from "@/app/api/backups/policies/route";
import * as policyRoute from "@/app/api/backups/policies/[id]/route";
import * as runsRoute from "@/app/api/backups/runs/route";
import * as runRoute from "@/app/api/backups/runs/[id]/route";
import { serializeRun } from "../backup/service";
import { appId, call, caller, N, num, obj, S, str, ToolError, type Handler, type JsonSchema, type Tool, type ToolContext } from "./helpers";
import { ConfigError, slugify, SLUG_RE, validateAppInput, validateHost, type AppInput } from "../apps/config";
import { validateRepoUrl } from "../deploy/git";
import { canPlaceOn, hostClaimError, PLACE_DENIED } from "../apps/placement";
import { looksSecret } from "../apps/dotenv";
import { parseVaultRef } from "../vault";
import { canUseRegistry, normalizeRegistryHost, visibleRegistries } from "../registryAuth";
import { appGitContext, diagnoseGithubAccess, gitCredentials, visibleGitAccounts } from "../gitAccounts";
import { remoteBranchHead } from "../apps/autoUpdate";
import { addProjectToGrant } from "../oauth/server";
import { checkSource, parseSourceInfo, type SourceCheckResult, type SourceInfo } from "../agent/sourceCheck";
import { appReadiness, sourceInfoFor } from "../agent/readiness";
import { domainState } from "../agent/domainCheck";
import { appLimitError, createdVia, lowMemoryWarning } from "../agent/limits";
import {
  connectionOf,
  createRequest,
  findOpenRequest,
  GENERATORS,
  loadRequest,
  RequestError,
  requestStatus,
  requestUrl,
  type ConfirmAction,
  type Generator,
  type SecretKey,
} from "../agent/requests";
import { nextRun, parseSources, type Source } from "../backup/config";

type FullApp = Application & { endpoint: Endpoint; environment: Environment & { project: Project }; domains: Domain[] };

const dryRun = { type: "boolean", description: "Only validate and say what would happen; change nothing (default false)" } as const;
const B = (description: string): JsonSchema => ({ type: "boolean", description });

function note(ctx: ToolContext, projectId: string | null | undefined) {
  ctx.audit = { ...(ctx.audit ?? {}), projectId: projectId ?? null };
}

function toolError(err: unknown): never {
  if (err instanceof ToolError) throw err;
  if (err instanceof ConfigError || err instanceof RequestError) throw new ToolError(err.message);
  throw err;
}

/** An app the caller may act on, or a ToolError that doesn't reveal apps they can't see. */
async function loadApp(ctx: ToolContext, id: string, permission: Permission): Promise<FullApp> {
  const user = caller(ctx);
  const app = /^c[a-z0-9]{24}$/.test(id)
    ? await prisma.application.findUnique({ where: { id }, include: { endpoint: true, environment: { include: { project: true } }, domains: { orderBy: { createdAt: "asc" } } } })
    : null;
  const projectId = app?.environment.projectId;
  if (!app || !can(user, "project.view", { projectId })) throw new ToolError("App not found");
  note(ctx, projectId);
  if (!can(user, permission, { projectId })) throw new ToolError("You (or this connection) don't have permission to do that in this project");
  return app;
}

async function loadProject(ctx: ToolContext, id: string, permission: Permission): Promise<Project> {
  const user = caller(ctx);
  const project = /^c[a-z0-9]{24}$/.test(id) ? await prisma.project.findUnique({ where: { id } }) : null;
  if (!project || !can(user, "project.view", { projectId: project.id })) throw new ToolError("Project not found");
  note(ctx, project.id);
  if (!can(user, permission, { projectId: project.id })) throw new ToolError("You (or this connection) don't have permission to do that in this project");
  return project;
}

async function loadEndpoint(ctx: ToolContext, id: string): Promise<Endpoint> {
  const ep = /^c[a-z0-9]{24}$/.test(id) ? await prisma.endpoint.findUnique({ where: { id } }) : null;
  if (!ep) throw new ToolError("Endpoint not found; list them with list_endpoints");
  if (!canPlaceOn(caller(ctx), ep.id)) throw new ToolError(PLACE_DENIED);
  return ep;
}

// ── sources ──────────────────────────────────────────────────────────────────

/** "org/repo" means GitHub. */
export function normalizeRepo(raw: unknown): string {
  const v = String(raw ?? "").trim().replace(/\.git$/, "");
  const url = /^[\w.-]+\/[\w.-]+$/.test(v) ? `https://github.com/${v}` : v;
  try {
    return validateRepoUrl(url);
  } catch (err) {
    throw new ToolError((err as Error).message);
  }
}

/** Replace an image reference's tag. */
export function imageWithTag(image: string, tag: string): string {
  const base = image.split("@")[0];
  const colon = base.lastIndexOf(":");
  const name = colon > -1 && !base.slice(colon).includes("/") ? base.slice(0, colon) : base;
  return `${name}:${tag}`;
}

const TAG_RE = /^[\w][\w.-]{0,127}$/;

/** create_app's source → the app fields the API takes. */
export function sourceFields(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ToolError("source is required: { type: image | dockerfile | compose, … }");
  const s = raw as Record<string, unknown>;
  const opt = (k: string) => (typeof s[k] === "string" && (s[k] as string).trim() ? (s[k] as string).trim() : undefined);
  const login = opt("registryLoginId");
  switch (s.type) {
    case "image": {
      const image = opt("image");
      if (!image) throw new ToolError("source.image is required, e.g. ghcr.io/acme/app");
      const tag = opt("tag");
      if (tag && !TAG_RE.test(tag)) throw new ToolError("source.tag isn't a valid tag");
      return { sourceType: "image", image: tag ? imageWithTag(image, tag) : image, ...(login ? { pullRegistryId: login } : {}) };
    }
    case "dockerfile":
      return {
        sourceType: "git-dockerfile",
        gitRepo: normalizeRepo(s.repo),
        gitBranch: opt("branch") ?? "main",
        dockerfilePath: opt("path") ?? "Dockerfile",
        buildContext: opt("context") ?? ".",
        ...(login ? { pullRegistryId: login } : {}),
      };
    case "compose":
      return {
        sourceType: "git-compose",
        gitRepo: normalizeRepo(s.repo),
        gitBranch: opt("branch") ?? "main",
        composePath: opt("composeFile") ?? "docker-compose.yml",
        ...(login ? { pullRegistryId: login } : {}),
      };
    default:
      throw new ToolError("source.type must be image, dockerfile or compose");
  }
}

function sameSource(app: Application, input: AppInput, pullRegistryId: string | undefined): boolean {
  if (app.sourceType !== input.sourceType) return false;
  if (pullRegistryId !== undefined && (app.pullRegistryId ?? undefined) !== pullRegistryId) return false;
  switch (input.sourceType) {
    case "image":
      return app.image === input.image;
    case "git-dockerfile":
      return app.gitRepo === input.gitRepo && app.gitBranch === input.gitBranch && app.dockerfilePath === input.dockerfilePath && app.buildContext === input.buildContext;
    case "git-compose":
      return app.gitRepo === input.gitRepo && app.gitBranch === input.gitBranch && app.composePath === input.composePath;
    default:
      return false;
  }
}

/** Problems of a source check as one message, numbered. */
function problems(check: SourceCheckResult): string {
  const lines = [
    ...check.errors,
    ...check.violations.map((v) => `[${v.rule}] ${v.message}`),
  ].map((l, i) => `${i + 1}. ${l}`);
  return `The app wasn't saved:\n${lines.join("\n")}${check.violations.length ? "\nThe compose policy can't be turned off from here: change the compose file in the repository." : ""}`;
}

function sourceSummary(info: SourceInfo) {
  return { services: info.services, exposedPorts: info.exposedPorts, expectedEnv: info.expectedEnv, databases: info.databases.map((d) => d.service) };
}

async function checkRegistryLogin(ctx: ToolContext, id: string | undefined, projectId: string) {
  if (!id) return;
  const r = /^c[a-z0-9]{24}$/.test(id) ? await prisma.registry.findUnique({ where: { id } }) : null;
  if (!r || !canUseRegistry(caller(ctx), r, projectId)) throw new ToolError("That registry login doesn't exist or this app can't use it; list them with list_registry_logins");
}

// ── secrets ──────────────────────────────────────────────────────────────────

/** Names that are plain despite matching the Import .env secret words, e.g. NEXTAUTH_URL, AUTH_DOMAIN. */
const PLAIN_SUFFIX = /_(URL|URI|HOST|HOSTS|DOMAIN|DOMAINS|ENABLED|MODE|PROVIDER|ISSUER|REDIRECT_URI|CALLBACK_URL)$/i;

/** Would this name hold a secret, by the Import .env rules? */
export function secretName(key: string): boolean {
  return looksSecret(key) && !PLAIN_SUFFIX.test(key);
}

/** A value that is a credential whatever its name: a URL with a password, a private key, a JWT. */
export function secretValue(value: string): boolean {
  return /:\/\/[^/\s:@]+:[^/\s@]+@/.test(value) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value) || /^eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}$/.test(value.trim());
}

const allowSecretValues = () => /^(1|true|yes)$/i.test((process.env.MCP_ALLOW_SECRET_VALUES ?? "").trim());

function refuseSecret(key: string, why: string): never {
  throw new ToolError(
    `${key} ${why}. Secret values never go through the chat: call request_env_secrets with keys ["${key}"] and send the person the link it returns (or use kind "vault" with a Vault reference). ` +
      "An admin can allow secret values for unattended automations with MCP_ALLOW_SECRET_VALUES=true.",
  );
}

/** Parse request_env_secrets keys: names, hints and generators, never values. */
export function parseSecretKeys(raw: unknown): SecretKey[] {
  if (!Array.isArray(raw) || !raw.length) throw new ToolError("keys is required: a list of variable names or { key, hint?, generate? }");
  if (raw.length > 50) throw new ToolError("Ask for at most 50 keys at once");
  const out: SecretKey[] = [];
  for (const item of raw) {
    const r = typeof item === "string" ? { key: item } : item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    if ("value" in r) throw new ToolError("request_env_secrets takes names only, never values");
    const key = String(r.key ?? "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) || key.length > 128) throw new ToolError(`"${key.slice(0, 60)}" isn't a valid variable name`);
    if (out.some((k) => k.key === key)) throw new ToolError(`${key} is listed twice`);
    const hint = typeof r.hint === "string" ? r.hint.trim().slice(0, 300) : "";
    const generate = r.generate === undefined || r.generate === null || r.generate === "" ? undefined : String(r.generate);
    if (generate && !(GENERATORS as readonly string[]).includes(generate)) throw new ToolError(`generate must be ${GENERATORS.join(", ")}`);
    out.push({ key, ...(hint ? { hint } : {}), ...(generate ? { generate: generate as Generator } : {}) });
  }
  return out;
}

async function confirmation(ctx: ToolContext, input: { action: ConfirmAction; projectId: string; applicationId?: string | null; payload: Record<string, unknown>; match: (p: Record<string, unknown>) => boolean }) {
  const user = caller(ctx);
  const conn = connectionOf(user);
  const existing = await findOpenRequest({ kind: "confirm", connection: conn.id, applicationId: input.applicationId ?? null, action: input.action, match: input.match });
  const r =
    existing ??
    (await createRequest({ kind: "confirm", user, projectId: input.projectId, applicationId: input.applicationId ?? null, action: input.action, payload: input.payload }).catch(toolError));
  return {
    confirmationRequired: true,
    requestId: r.id,
    url: requestUrl(ctx.origin, r.id),
    expiresAt: r.expiresAt,
    next: "Send the person this link to confirm in DeployNow, then follow it with get_confirmation.",
  };
}

// ── backups ──────────────────────────────────────────────────────────────────

/** Apps a project-limited connection may reach, or null for no limit. */
async function scopedApps(ctx: ToolContext): Promise<{ id: string; slug: string; endpointId: string }[] | null> {
  const scope = caller(ctx).projectScope;
  if (!scope) return null;
  return prisma.application.findMany({ where: { environment: { projectId: { in: scope } } }, select: { id: true, slug: true, endpointId: true } });
}

/** Does a policy only back up things of these apps? */
export function policyWithin(policy: { endpointId: string | null; sources: string }, apps: { id: string; slug: string; endpointId: string }[]): boolean {
  const sources = parseSources(policy.sources);
  if (!policy.endpointId || !sources.length) return false;
  const here = apps.filter((a) => a.endpointId === policy.endpointId);
  return sources.every((s: Source) =>
    s.type === "app" ? here.some((a) => a.id === s.applicationId) : s.type === "db" ? here.some((a) => s.container.startsWith(`${a.slug}-`)) : s.type === "volume" ? here.some((a) => s.name.startsWith(`${a.slug}_`) || s.name.startsWith(`dn-${a.slug}-`)) : false,
  );
}

async function policyForCaller(ctx: ToolContext, id: string) {
  const p = /^c[a-z0-9]{20,30}$/.test(id) ? await prisma.backupPolicy.findUnique({ where: { id } }) : null;
  if (!p) throw new ToolError("Backup policy not found");
  const apps = await scopedApps(ctx);
  if (apps && !policyWithin(p, apps)) throw new ToolError("Backup policy not found");
  const app = parseSources(p.sources).find((s): s is Extract<Source, { type: "app" }> => s.type === "app");
  if (app) note(ctx, (await prisma.application.findUnique({ where: { id: app.applicationId }, select: { environment: { select: { projectId: true } } } }))?.environment.projectId);
  return p;
}

// ── the tools ────────────────────────────────────────────────────────────────

const sourceSchema: JsonSchema = {
  type: "object",
  description:
    'Where the app comes from. One of: { type: "image", image, tag?, registryLoginId? }; { type: "dockerfile", repo, branch, path?, context? }; { type: "compose", repo, branch, composeFile, registryLoginId? }. repo is an https URL or "org/repo" on GitHub.',
  properties: {
    type: { type: "string", enum: ["image", "dockerfile", "compose"] },
    image: S("Image, e.g. ghcr.io/acme/app (image apps)"),
    tag: S("Tag, e.g. 1.4.2 or latest (image apps)"),
    repo: S('Repository: https URL or "org/repo" for GitHub'),
    branch: S("Branch (default main)"),
    path: S("Dockerfile path in the repository (default Dockerfile)"),
    context: S("Build context in the repository (default .)"),
    composeFile: S("Compose file in the repository (default docker-compose.yml)"),
    registryLoginId: S("Registry login to pull private images with, from list_registry_logins or request_registry_login"),
  },
  required: ["type"],
  additionalProperties: false,
};

export const AGENT_TOOLS: Tool[] = [
  {
    name: "create_project",
    title: "Create a project",
    description:
      "Create a project with its environments (default: production). Idempotent: if a project with this short name exists, it is returned and missing environments are added. Use dry_run to check first.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        name: S("Project name, e.g. Encorp Analyst"),
        slug: S("Short name (lowercase, digits, dashes); default from the name"),
        description: S("Optional description"),
        environments: { type: "array", items: { type: "string" }, description: 'Environment names (default ["production"]); production is always created' },
        defaultEndpointId: S("Endpoint new apps run on by default, from list_endpoints"),
        dry_run: dryRun,
      },
      ["name"],
    ),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const name = String(a.name ?? "").trim();
      if (!name || name.length > 64) throw new ToolError("Give the project a name (up to 64 characters)");
      const slug = String(a.slug ?? "").trim() || slugify(name);
      if (!SLUG_RE.test(slug)) throw new ToolError("slug may use lowercase letters, digits and dashes");
      const envNames = [...new Set(["production", ...(Array.isArray(a.environments) ? a.environments.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : [])])];
      if (envNames.length > 10) throw new ToolError("At most 10 environments");
      for (const e of envNames) if (e.length > 32 || !SLUG_RE.test(slugify(e))) throw new ToolError(`Invalid environment name ${e.slice(0, 40)}`);
      const defaultEndpointId = str(a, "defaultEndpointId", false);
      if (defaultEndpointId) await loadEndpoint(ctx, defaultEndpointId);

      const existing = await prisma.project.findFirst({ where: { OR: [{ slug }, { name }] }, include: { environments: true } });
      if (existing && !can(user, "project.view", { projectId: existing.id })) throw new ToolError("A project with that name already exists");
      if (existing) note(ctx, existing.id);
      if (!existing && !can(user, "project.create")) throw new ToolError("You (or this connection) can't create projects");
      const toAdd = envNames.filter((e) => !existing?.environments.some((x) => x.slug === slugify(e)));
      if (existing && toAdd.length && !can(user, "app.manage", { projectId: existing.id })) throw new ToolError("You can't add environments to this project");

      if (a.dry_run === true) {
        return existing
          ? { dryRun: true, exists: true, projectId: existing.id, slug: existing.slug, wouldAddEnvironments: toAdd }
          : { dryRun: true, exists: false, wouldCreate: { name, slug, environments: envNames, defaultEndpointId: defaultEndpointId || null } };
      }

      let projectId = existing?.id;
      if (!projectId) {
        const made = (await call(projectsRoute.POST as Handler, ctx, "/projects", { method: "POST", body: { name, slug, description: String(a.description ?? "").slice(0, 500), endpointId: defaultEndpointId || undefined } })) as { id: string };
        projectId = made.id;
        note(ctx, projectId);
        // A project-limited connection may work in what it creates
        if (user.oauth && user.projectScope) {
          await addProjectToGrant(user.oauth.grantId, projectId);
          user.projectScope = [...user.projectScope, projectId];
        }
      }
      for (const e of toAdd) {
        if (e === "production" && !existing) continue;
        await call(projectEnvsRoute.POST as Handler, ctx, `/projects/${projectId}/environments`, { method: "POST", params: { id: projectId }, body: { name: e, endpointId: defaultEndpointId || undefined } });
      }
      const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, include: { environments: { orderBy: { createdAt: "asc" } } } });
      ctx.audit = { ...ctx.audit, result: { projectId: p.id, created: !existing } };
      return {
        projectId: p.id,
        slug: p.slug,
        created: !existing,
        environments: p.environments.map((e) => ({ id: e.id, name: e.name, slug: e.slug, defaultEndpointId: e.defaultEndpointId })),
      };
    },
  },
  {
    name: "create_environment",
    title: "Add an environment",
    description: "Add an environment (e.g. staging) to a project. Idempotent: an environment with the same name is returned as is.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj({ projectId: S("Project id, from list_projects or create_project"), name: S("Environment name, e.g. staging"), defaultEndpointId: S("Endpoint its apps run on by default"), dry_run: dryRun }, ["projectId", "name"]),
    run: async (a, ctx) => {
      const project = await loadProject(ctx, str(a, "projectId"), "app.manage");
      const name = String(a.name ?? "").trim().toLowerCase();
      const slug = slugify(name);
      if (!name || name.length > 32 || !SLUG_RE.test(slug)) throw new ToolError("Name the environment, e.g. staging");
      const defaultEndpointId = str(a, "defaultEndpointId", false);
      if (defaultEndpointId) await loadEndpoint(ctx, defaultEndpointId);
      const existing = await prisma.environment.findUnique({ where: { projectId_slug: { projectId: project.id, slug } } });
      if (a.dry_run === true) return { dryRun: true, exists: !!existing, ...(existing ? { environmentId: existing.id } : { wouldCreate: { name, slug, defaultEndpointId: defaultEndpointId || null } }) };
      if (existing) return { environmentId: existing.id, slug: existing.slug, created: false };
      const env = (await call(projectEnvsRoute.POST as Handler, ctx, `/projects/${project.id}/environments`, { method: "POST", params: { id: project.id }, body: { name, endpointId: defaultEndpointId || undefined } })) as { id: string; slug: string };
      return { environmentId: env.id, slug: env.slug, created: true };
    },
  },
  {
    name: "create_app",
    title: "Create an app",
    description:
      "Create an app from an image, a Dockerfile in Git or a docker-compose file in Git. Before saving, DeployNow checks that it can read the repository and branch, that the compose file passes the compose policy (all violations are listed), that the images resolve with the registry login, and reads .env.example into expectedEnv. Does not deploy. Idempotent by name within the environment. Use dry_run to see the result without saving.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        environmentId: S("Environment id, from create_project or list_projects"),
        name: S("App name"),
        endpointId: S("Endpoint to run on (default: the environment's)"),
        source: sourceSchema,
        autoUpdate: B("Redeploy when the branch or image tag gets something new (default off)"),
        dry_run: dryRun,
      },
      ["environmentId", "name", "source"],
    ),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const environmentId = str(a, "environmentId");
      const env = /^c[a-z0-9]{24}$/.test(environmentId) ? await prisma.environment.findUnique({ where: { id: environmentId }, include: { project: true } }) : null;
      if (!env || !can(user, "project.view", { projectId: env.projectId })) throw new ToolError("Environment not found");
      note(ctx, env.projectId);
      if (!can(user, "app.manage", { projectId: env.projectId })) throw new ToolError("You (or this connection) can't create apps in this project");
      const endpointId = str(a, "endpointId", false) || env.defaultEndpointId || "";
      if (!endpointId) throw new ToolError("The environment has no default endpoint: pass endpointId (see list_endpoints)");
      const endpoint = await loadEndpoint(ctx, endpointId);
      const fields = sourceFields(a.source);
      const name = String(a.name ?? "").trim();
      let input: AppInput;
      try {
        input = validateAppInput({ name, ...fields, updatePolicy: "manual" });
      } catch (err) {
        toolError(err);
      }
      const pullRegistryId = fields.pullRegistryId as string | undefined;
      await checkRegistryLogin(ctx, pullRegistryId, env.projectId);

      const same = await prisma.application.findFirst({ where: { environmentId, slug: input.slug } });
      if (same) {
        if (!sameSource(same, input, pullRegistryId)) throw new ToolError(`An app named ${same.name} already exists in ${env.name} with a different source: change it with update_app_source (appId ${same.id})`);
        const info = parseSourceInfo(same.sourceCheck);
        return { appId: same.id, status: same.status, created: false, ...(info ? sourceSummary(info) : {}) };
      }
      if (await prisma.application.findUnique({ where: { endpointId_slug: { endpointId, slug: input.slug } } })) {
        throw new ToolError(`An app named ${input.slug} already runs on ${endpoint.name}; choose another name`);
      }
      const conn = connectionOf(user);
      const limit = await appLimitError(conn.id);
      const warnings: string[] = [];
      const mem = lowMemoryWarning(endpoint);
      if (mem) warnings.push(mem);

      const check = await checkSource({ ...input, pull: { projectId: env.projectId, pullRegistryId: pullRegistryId ?? null }, git: { projectId: env.projectId } });
      warnings.push(...check.warnings);
      const summary = { ...sourceSummary(check.info), warnings };
      if (a.dry_run === true) {
        return { dryRun: true, valid: check.ok && !limit, wouldCreate: { name: input.name, slug: input.slug, endpoint: endpoint.name, environment: env.name, sourceType: input.sourceType }, errors: [...check.errors, ...(limit ? [limit] : [])], violations: check.violations, ...summary };
      }
      if (limit) throw new ToolError(limit);
      if (!check.ok) throw new ToolError(problems(check));
      const made = (await call(appsRoute.POST as Handler, ctx, "/apps", {
        method: "POST",
        body: { environmentId, endpointId, name: input.name, slug: input.slug, ...fields, ...(a.autoUpdate !== undefined ? { autoUpdate: a.autoUpdate === true } : {}) },
      })) as { id: string };
      await prisma.application.update({ where: { id: made.id }, data: { sourceCheck: JSON.stringify(check.info), createdVia: createdVia(conn.id) } });
      ctx.audit = { ...ctx.audit, result: { appId: made.id } };
      const secrets = check.info.expectedEnv.filter((e) => e.secretGuess && !e.hasDefault).map((e) => e.key);
      return {
        appId: made.id,
        status: "new",
        created: true,
        ...summary,
        next: [
          "Set plain values with set_app_env.",
          secrets.length ? `Ask the person for secrets with request_env_secrets (keys like ${secrets.slice(0, 5).join(", ")}).` : "",
          "Add a domain with add_domain, then call get_app_readiness and deploy_app.",
        ].filter(Boolean),
      };
    },
  },
  {
    name: "update_app_source",
    title: "Change an app's source",
    description: "Change an app's branch, compose file, Dockerfile path, image or tag, registry login or auto-update. The new source is checked like create_app before it is saved. Takes effect on the next deploy.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        appId,
        branch: S("Git branch"),
        composeFile: S("Compose file in the repository (compose apps)"),
        path: S("Dockerfile path (Dockerfile apps)"),
        context: S("Build context (Dockerfile apps)"),
        image: S("Image without tag (image apps)"),
        tag: S("Image tag (image apps)"),
        registryLoginId: S('Registry login to pull with ("" to use the default)'),
        autoUpdate: B("Turn auto-update on or off"),
        dry_run: dryRun,
      },
      ["appId"],
    ),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "app.manage");
      const body: Record<string, unknown> = {};
      const opt = (k: string) => (typeof a[k] === "string" && (a[k] as string).trim() ? (a[k] as string).trim() : undefined);
      const isGit = app.sourceType === "git-dockerfile" || app.sourceType === "git-compose";
      if (opt("branch")) {
        if (!isGit) throw new ToolError("Only Git apps have a branch");
        body.gitBranch = opt("branch");
      }
      if (opt("composeFile")) {
        if (app.sourceType !== "git-compose") throw new ToolError("Only compose apps from Git have a compose file path");
        body.composePath = opt("composeFile");
      }
      if (opt("path") || opt("context")) {
        if (app.sourceType !== "git-dockerfile") throw new ToolError("Only Dockerfile apps have a Dockerfile path and build context");
        if (opt("path")) body.dockerfilePath = opt("path");
        if (opt("context")) body.buildContext = opt("context");
      }
      if (opt("image") || opt("tag")) {
        if (app.sourceType !== "image") throw new ToolError("Only image apps have an image; compose apps set images in the compose file");
        const tag = opt("tag");
        if (tag && !TAG_RE.test(tag)) throw new ToolError("tag isn't a valid tag");
        const image = opt("image") ?? app.image;
        body.image = tag ? imageWithTag(image, tag) : image;
      }
      if (a.registryLoginId !== undefined) {
        const id = String(a.registryLoginId ?? "").trim();
        await checkRegistryLogin(ctx, id || undefined, app.environment.projectId);
        body.pullRegistryId = id || null;
      }
      if (a.autoUpdate !== undefined) body.autoUpdate = a.autoUpdate === true;
      if (!Object.keys(body).length) throw new ToolError("Pass what to change: branch, composeFile, path, context, image, tag, registryLoginId or autoUpdate");

      const sourceChanged = ["gitBranch", "composePath", "dockerfilePath", "buildContext", "image", "pullRegistryId"].some((k) => k in body);
      let check: SourceCheckResult | null = null;
      if (sourceChanged) {
        let merged: AppInput;
        try {
          merged = validateAppInput(body, app);
        } catch (err) {
          toolError(err);
        }
        const pullRegistryId = "pullRegistryId" in body ? (body.pullRegistryId as string | null) : app.pullRegistryId;
        check = await checkSource({ ...merged, pull: { projectId: app.environment.projectId, pullRegistryId, pushRegistryId: app.registryId }, git: { projectId: app.environment.projectId, gitAccountId: app.gitAccountId } });
      }
      if (a.dry_run === true) {
        return { dryRun: true, valid: check ? check.ok : true, wouldChange: Object.keys(body), ...(check ? { errors: check.errors, violations: check.violations, warnings: check.warnings, ...sourceSummary(check.info) } : {}) };
      }
      if (check && !check.ok) throw new ToolError(problems(check));
      await call(appRoute.PATCH as Handler, ctx, `/apps/${app.id}`, { method: "PATCH", params: { id: app.id }, body });
      if (check) await prisma.application.update({ where: { id: app.id }, data: { sourceCheck: JSON.stringify(check.info) } });
      return { appId: app.id, changed: Object.keys(body), redeployNeeded: true, ...(check ? { ...sourceSummary(check.info), warnings: check.warnings } : {}) };
    },
  },
  {
    name: "set_app_env",
    title: "Set plain environment variables",
    description:
      "Add, change or remove an app's plain environment variables (URLs, feature flags, allowed hosts…) or Vault references. Refuses secrets: a name that looks like a secret (the Import .env rules), secret: true, a value that is a credential, or overwriting a secret. For those, call request_env_secrets and send the person the link. Variables you don't mention stay as they are. Takes effect on the next deploy.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj(
      {
        appId,
        set: {
          type: "array",
          description: "Variables to add or change",
          items: obj(
            {
              key: S("Variable name"),
              value: S('Plain value, or for kind "vault" a reference such as secret/app#KEY'),
              kind: { type: "string", enum: ["plain", "vault"], description: "plain (default) or vault" },
              secret: B("Not accepted: secrets go through request_env_secrets"),
            },
            ["key", "value"],
          ),
        },
        remove: { type: "array", description: "Names of variables to remove", items: { type: "string" } },
      },
      ["appId"],
    ),
    run: async (a, ctx) => {
      const id = str(a, "appId");
      await loadApp(ctx, id, "app.env");
      const set = Array.isArray(a.set) ? (a.set as Record<string, unknown>[]) : [];
      const remove = new Set(Array.isArray(a.remove) ? a.remove.map(String) : []);
      if (!set.length && !remove.size) throw new ToolError("Pass set or remove");
      if (set.length > 100) throw new ToolError("At most 100 variables at once");
      const app = (await call(appRoute.GET as Handler, ctx, `/apps/${id}`, { params: { id } })) as { env: { key: string; kind: string; value: string | null }[] };
      // Existing secrets come back with value null, which the API reads as "keep"
      const env = new Map(app.env.map((e) => [e.key, { key: e.key, kind: e.kind, value: e.value }]));
      const allow = allowSecretValues();
      for (const k of remove) env.delete(k);
      for (const v of set) {
        const key = String(v.key ?? "").trim();
        if (!key) throw new ToolError("Each variable needs a key");
        const value = String(v.value ?? "");
        const before = env.get(key);
        let kind = v.kind === "vault" ? "vault" : "plain";
        if (v.secret === true) {
          if (!allow) refuseSecret(key, "is marked secret");
          kind = "secret";
        }
        if (kind === "vault") {
          try {
            parseVaultRef(value.trim());
          } catch (err) {
            throw new ToolError(`${key}: ${(err as Error).message}`);
          }
        } else if (!allow && kind === "plain") {
          if (before?.kind === "secret") refuseSecret(key, "is stored as a secret, and a plain value would replace it");
          if (secretName(key)) refuseSecret(key, "looks like a secret by its name");
          if (secretValue(value)) refuseSecret(key, "has a value that is a credential");
        }
        env.set(key, { key, kind, value });
      }
      await call(appRoute.PATCH as Handler, ctx, `/apps/${id}`, { method: "PATCH", params: { id }, body: { env: [...env.values()] } });
      const after = (await call(appRoute.GET as Handler, ctx, `/apps/${id}`, { params: { id } })) as { env: unknown };
      return { updated: true, note: "Deploy the app for the change to take effect.", env: after.env };
    },
  },
  {
    name: "request_env_secrets",
    title: "Ask the person for secrets",
    description:
      "Ask a person to enter secret values (API keys, client secrets, passwords) in DeployNow. Returns a link for the person: they sign in, fill the values, and DeployNow stores them encrypted. With generate, DeployNow makes the value on the server and shows it to the person once (for keys like ENCRYPTION_KEY that must also be kept elsewhere). You never see a value: follow the request with get_secret_request.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        appId,
        keys: {
          type: "array",
          description: 'Names, or { key, hint?, generate?: "base64-32" | "hex-24" | "uuid" }. Never values.',
          items: { anyOf: [{ type: "string" }, obj({ key: S("Variable name"), hint: S("Where the person finds it, e.g. Google Cloud console → Credentials"), generate: { type: "string", enum: [...GENERATORS] } }, ["key"])] },
        },
        message: S("A short note shown to the person on the page"),
      },
      ["appId", "keys"],
    ),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "app.env");
      const keys = parseSecretKeys(a.keys);
      const user = caller(ctx);
      const names = keys.map((k) => k.key).sort().join(",");
      const existing = await findOpenRequest({
        kind: "env_secrets",
        connection: connectionOf(user).id,
        applicationId: app.id,
        match: (p) => ((p.keys as SecretKey[]) ?? []).map((k) => k.key).sort().join(",") === names,
      });
      const r = existing ?? (await createRequest({ kind: "env_secrets", user, projectId: app.environment.projectId, applicationId: app.id, payload: { keys }, message: typeof a.message === "string" ? a.message : "" }).catch(toolError));
      return {
        requestId: r.id,
        url: requestUrl(ctx.origin, r.id),
        expiresAt: r.expiresAt,
        keys: keys.map((k) => k.key),
        next: "Send the person this link. They sign in to DeployNow and enter the values there; then check with get_secret_request.",
      };
    },
  },
  {
    name: "get_secret_request",
    title: "Follow a secret or registry request",
    description: "The state of a request_env_secrets or request_registry_login request: pending, completed or expired, with the keys filled and still missing. Never returns a value.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ requestId: S("Request id, from request_env_secrets or request_registry_login") }, ["requestId"]),
    run: async (a, ctx) => {
      const r = await ownRequest(ctx, str(a, "requestId"));
      if (r.kind === "confirm") throw new ToolError("That is a confirmation: follow it with get_confirmation");
      return requestStatus(r, ctx.origin);
    },
  },
  {
    name: "get_confirmation",
    title: "Follow a confirmation",
    description: "The state of a step waiting for a person's confirmation (first deploy, remove_domain, delete_backup_policy): pending, completed (with what it started, e.g. deploymentId), rejected or expired.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ requestId: S("The requestId a tool returned with confirmationRequired") }, ["requestId"]),
    run: async (a, ctx) => {
      const r = await ownRequest(ctx, str(a, "requestId"));
      if (r.kind !== "confirm") throw new ToolError("That is a secret or registry request: follow it with get_secret_request");
      return requestStatus(r, ctx.origin);
    },
  },
  {
    name: "get_app_readiness",
    title: "Is an app ready to deploy?",
    description:
      "What an app still needs before deploy_app: expected variables and secrets that aren't set (from .env.example and the compose file), images DeployNow can't pull, domains that can't route. DNS and certificate problems come as warnings. Call it before deploy_app and tell the person exactly what is left.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ appId }, ["appId"]),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "project.view");
      return appReadiness(app);
    },
  },
  {
    name: "deploy_app",
    title: "Deploy an app",
    description:
      "Deploy or redeploy an app. Refuses while get_app_readiness reports something missing (an admin may pass force). The first deploy of a new app needs a person's confirmation: you get confirmationRequired with a link; once they confirm, get_confirmation returns the deploymentId. Follow a deployment with get_deployment. For Git apps, commitSha deploys a specific commit.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj({ appId, commitSha: S("Full 40-character commit SHA (Git apps only, optional)"), force: B("Deploy even though readiness reports something missing (admins only)") }, ["appId"]),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const app = await loadApp(ctx, str(a, "appId"), "app.deploy");
      const commitSha = str(a, "commitSha", false);
      const force = a.force === true;
      if (force && !can(user, "project.admin", { projectId: app.environment.projectId })) throw new ToolError("Only admins can force a deploy past the readiness check");
      const readiness = force ? null : await appReadiness(app);
      if (readiness && !readiness.ready) {
        throw new ToolError(`${app.name} isn't ready to deploy:\n${readiness.missing.map((m, i) => `${i + 1}. [${m.kind}] ${m.detail}`).join("\n")}`);
      }
      const deployedBefore = await prisma.deployment.count({ where: { applicationId: app.id } });
      if (!deployedBefore) {
        return {
          ...(await confirmation(ctx, {
            action: "first_deploy",
            projectId: app.environment.projectId,
            applicationId: app.id,
            payload: { appId: app.id, ...(commitSha ? { commitSha } : {}), summary: `First deploy of ${app.name} (${app.environment.project.name} / ${app.environment.name}) on ${app.endpoint.name}` },
            match: () => true,
          })),
          ...(readiness?.warnings.length ? { warnings: readiness.warnings } : {}),
        };
      }
      const dep = await call(deployRoute.POST as Handler, ctx, `/apps/${app.id}/deploy`, { method: "POST", params: { id: app.id }, body: commitSha ? { commitSha } : {} });
      return { ...(dep as object), ...(readiness?.warnings.length ? { warnings: readiness.warnings } : {}) };
    },
  },
  {
    name: "list_registry_logins",
    title: "List registry logins",
    description: "Registry logins this app could pull with: yours (personal) and shared ones. Tokens are never included.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ projectId: S("Only logins an app in this project may use (optional)") }),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const projectId = str(a, "projectId", false);
      if (projectId) await loadProject(ctx, projectId, "project.view");
      const rows = await visibleRegistries(user, projectId ? { projectId } : {});
      return rows
        .filter((r) => !user.projectScope || !r.projectId || user.projectScope.includes(r.projectId))
        .map((r) => ({ id: r.id, name: r.name, registry: r.host, username: r.username, scope: r.ownerType, projectId: r.projectId, lastTestAt: r.lastTestAt, lastTestOk: r.lastTestOk }));
    },
  },
  {
    name: "list_git_accounts",
    title: "List Git accounts",
    description: "Git accounts (tokens for private repositories) a Git app could fetch with: yours (personal) and shared ones. Tokens are never included. Separate from registry logins.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ projectId: S("Only accounts an app in this project may use (optional)") }),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const projectId = str(a, "projectId", false);
      if (projectId) await loadProject(ctx, projectId, "project.view");
      const rows = await visibleGitAccounts(user, projectId ? { projectId } : {});
      return rows
        .filter((r) => !user.projectScope || !r.projectId || user.projectScope.includes(r.projectId))
        .map((r) => ({ id: r.id, name: r.name, host: r.host, username: r.username, scope: r.ownerType, projectId: r.projectId, lastTestAt: r.lastTestAt, lastTestOk: r.lastTestOk, lastTestMessage: r.lastTestMessage }));
    },
  },
  {
    name: "check_git_access",
    title: "Check access to an app's repository",
    description:
      "Can DeployNow read a Git app's repository and branch? Tries the Git accounts a deploy would, in order, and says which worked, or why the host refused them (for GitHub: token type, scopes, SSO, organization policy). Deploys nothing.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ appId }, ["appId"]),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "app.manage");
      if (app.sourceType !== "git-dockerfile" && app.sourceType !== "git-compose") throw new ToolError("This app doesn't deploy from a Git repository");
      const tokens = await gitCredentials(app.gitRepo, appGitContext(app));
      const branch = app.gitBranch || "main";
      try {
        const sha = await remoteBranchHead(app.gitRepo, branch, tokens, { diagnose: diagnoseGithubAccess });
        return { ok: true, message: `Can read ${branch} (${sha.slice(0, 12)})`, tried: tokens.map((t) => t.label) };
      } catch (err) {
        return { ok: false, message: (err as Error).message, tried: tokens.map((t) => t.label) };
      }
    },
  },
  {
    name: "request_registry_login",
    title: "Ask the person for a registry login",
    description:
      'Ask a person to add a registry login (user and token, e.g. a GitHub token with read:packages for ghcr.io) in DeployNow. Returns a link; the person enters the token there. Follow it with get_secret_request, which returns registryLoginId when done. scope "shared" with a projectId makes a login for that project\'s apps; "personal" is the person\'s own.',
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        registry: S("Registry host, e.g. ghcr.io or docker.io"),
        scope: { type: "string", enum: ["personal", "shared"], description: "personal (default) or shared" },
        projectId: S("For a shared login: limit it to this project (recommended)"),
        purpose: S("Why it is needed, shown to the person, e.g. pull ghcr.io/acme/analyst"),
      },
      ["registry"],
    ),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const registry = normalizeRegistryHost(String(a.registry ?? ""));
      if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(registry) || !registry.includes(".")) throw new ToolError("registry must be a host such as ghcr.io");
      const scope = a.scope === "shared" ? "shared" : "personal";
      const projectId = str(a, "projectId", false);
      if (projectId) await loadProject(ctx, projectId, "app.manage");
      else if (user.projectScope && scope === "shared") throw new ToolError("This connection is limited to some projects: pass projectId for a shared login");
      const purpose = typeof a.purpose === "string" ? a.purpose.trim().slice(0, 300) : "";
      const existing = await findOpenRequest({ kind: "registry_login", connection: connectionOf(user).id, match: (p) => p.registry === registry && p.scope === scope && (p.projectId ?? "") === projectId });
      const r = existing ?? (await createRequest({ kind: "registry_login", user, projectId: projectId || null, payload: { registry, scope, ...(projectId ? { projectId } : {}), purpose } }).catch(toolError));
      return { requestId: r.id, url: requestUrl(ctx.origin, r.id), expiresAt: r.expiresAt, next: "Send the person this link; they enter the user and token in DeployNow. Then call get_secret_request." };
    },
  },
  {
    name: "add_domain",
    title: "Add a domain",
    description:
      "Route a host name to an app (compose apps: to one service and port), with HTTPS from Let's Encrypt. redirectFrom hosts (e.g. www) redirect to it. Returns the DNS record that is needed and whether it is there yet. Idempotent by host. Takes effect on the next deploy.",
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        appId,
        host: S("Host name, e.g. analyst.example.com"),
        service: S("Compose service that gets the traffic (compose apps)"),
        port: N("Port the app listens on inside the container", 1, 65535),
        redirectFrom: { type: "array", items: { type: "string" }, description: "Hosts that redirect to this one, e.g. www.example.com" },
        https: B("Get a Let's Encrypt certificate (default true)"),
        dry_run: dryRun,
      },
      ["appId", "host", "port"],
    ),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "app.manage");
      let host: string;
      let redirects: string[];
      try {
        host = validateHost(a.host);
        redirects = (Array.isArray(a.redirectFrom) ? a.redirectFrom : []).slice(0, 10).map((h) => validateHost(h)).filter((h) => h !== host);
      } catch (err) {
        toolError(err);
      }
      const port = num(a, "port", 1, 65535, 0);
      if (!port) throw new ToolError("port is required");
      const service = typeof a.service === "string" ? a.service.trim() : "";
      const isCompose = app.sourceType === "compose" || app.sourceType === "git-compose";
      if (isCompose) {
        const { info } = await sourceInfoFor(app);
        if (!service && info.services.length > 1) throw new ToolError(`Pass service: one of ${info.services.join(", ")}`);
        if (service && info.services.length && !info.services.includes(service)) throw new ToolError(`There is no service ${service}; the compose file has ${info.services.join(", ")}`);
        const ports = info.exposedPorts[service || info.services[0]];
        if (ports?.length && !ports.includes(port)) (ctx.audit ??= {}).result = { note: `port ${port} isn't among the exposed ports ${ports.join(", ")}` };
      } else if (service) {
        throw new ToolError("service is only for compose apps");
      }
      const https = a.https !== false;
      const sameHost = app.domains.find((d) => d.host === host && d.path === "/");
      if (sameHost && (sameHost.containerPort !== port || (sameHost.service || "") !== service || !!sameHost.redirectTo)) {
        throw new ToolError(`${host} is already on this app with port ${sameHost.containerPort}${sameHost.service ? ` (service ${sameHost.service})` : ""}; remove it first with remove_domain`);
      }
      const problemsFound: string[] = [];
      if (app.endpoint.proxyMode === "none") problemsFound.push(`${app.endpoint.name} has no edge proxy: a person sets it up under Endpoints → ${app.endpoint.name}`);
      for (const h of [host, ...redirects]) {
        if (h === host && sameHost) continue;
        if (app.domains.some((d) => d.host === h)) continue;
        const claim = await hostClaimError(h, app.environment.projectId);
        if (claim) problemsFound.push(claim);
        else if (await prisma.domain.findUnique({ where: { host_path: { host: h, path: "/" } } })) problemsFound.push(`${h} is already used by another app`);
      }
      const deployed = !!app.currentDeploymentId;
      const state = await domainState(host, app.endpoint, { https, since: sameHost?.createdAt ?? new Date(), deployed });
      if (a.dry_run === true) return { dryRun: true, valid: !problemsFound.length, errors: problemsFound, exists: !!sameHost, host, redirectFrom: redirects, dns: state.dns };
      if (problemsFound.length) throw new ToolError(problemsFound.join("\n"));
      let domainId = sameHost?.id;
      if (!sameHost) {
        const d = (await call(domainsRoute.POST as Handler, ctx, `/apps/${app.id}/domains`, { method: "POST", params: { id: app.id }, body: { host, containerPort: port, service, https } })) as { id: string };
        domainId = d.id;
      }
      for (const r of redirects) {
        if (app.domains.some((d) => d.host === r)) continue;
        await call(domainsRoute.POST as Handler, ctx, `/apps/${app.id}/domains`, { method: "POST", params: { id: app.id }, body: { host: r, redirectTo: `https://${host}`, https } });
      }
      return {
        domainId,
        host,
        created: !sameHost,
        redirectFrom: redirects,
        dns: state.dns,
        certificate: deployed ? state.certificate : "pending",
        redeployNeeded: true,
        next: state.dns.ok === false ? `Ask the person to create DNS record ${host} → ${state.dns.expected || "the server's address"}, then deploy.` : "Deploy for the domain to take effect.",
      };
    },
  },
  {
    name: "check_domain",
    title: "Check a domain",
    description: "DNS and certificate state of an app's domains now: the record DNS needs, what it has, and whether the certificate is issued.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ appId, host: S("Only this host (optional)") }, ["appId"]),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "project.view");
      const host = typeof a.host === "string" ? a.host.trim().toLowerCase() : "";
      const list = app.domains.filter((d) => !host || d.host === host);
      if (!list.length) throw new ToolError(host ? `${host} isn't one of this app's domains` : "The app has no domains");
      const deployed = !!app.currentDeploymentId;
      const out = [];
      for (const d of list.slice(0, 10)) {
        const s = await domainState(d.host, app.endpoint, { https: d.https, since: d.createdAt, deployed });
        out.push({ domainId: d.id, ...s, ...(d.redirectTo ? { redirectTo: d.redirectTo } : { service: d.service, port: d.containerPort }) });
      }
      return { appId: app.id, deployed, domains: out };
    },
  },
  {
    name: "remove_domain",
    title: "Remove a domain",
    description: "Remove one of an app's domains. A person must confirm in DeployNow: you get a link, then follow it with get_confirmation.",
    minRole: "operator",
    readOnly: false,
    destructive: true,
    inputSchema: obj({ appId, host: S("The host to remove"), domainId: S("Or its domain id") }, ["appId"]),
    run: async (a, ctx) => {
      const app = await loadApp(ctx, str(a, "appId"), "app.manage");
      const host = typeof a.host === "string" ? a.host.trim().toLowerCase() : "";
      const domainId = str(a, "domainId", false);
      const d = app.domains.find((x) => (domainId && x.id === domainId) || (host && x.host === host));
      if (!d) throw new ToolError("That domain isn't on this app; see check_domain or get_app");
      return confirmation(ctx, {
        action: "remove_domain",
        projectId: app.environment.projectId,
        applicationId: app.id,
        payload: { appId: app.id, domainId: d.id, host: d.host, summary: `Remove ${d.host}${d.path === "/" ? "" : d.path} from ${app.name}` },
        match: (p) => p.domainId === d.id,
      });
    },
  },
  {
    name: "list_backup_destinations",
    title: "List backup destinations",
    description: "Where backups can go (S3-compatible buckets set up by an admin). Their keys stay in DeployNow; add new destinations in the UI.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({}),
    run: async (_a, ctx) => {
      if (!can(caller(ctx), "backup.view")) throw new ToolError("You don't have permission to see backups");
      const rows = await prisma.backupDestination.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, provider: true } });
      return rows;
    },
  },
  {
    name: "create_backup_policy",
    title: "Back up an app on a schedule",
    description:
      'Create a backup policy for an app: "databases" dumps its database services (postgres, mysql, mongo, redis found in the compose file), "volumes" backs up its named volumes. destinationId comes from list_backup_destinations. Idempotent per app and sources.',
    minRole: "operator",
    readOnly: false,
    idempotent: true,
    inputSchema: obj(
      {
        appId,
        sources: { type: "array", items: { type: "string", enum: ["databases", "volumes"] }, description: 'What to back up: "databases", "volumes" or both' },
        schedule: S('Cron, in the server\'s time zone (default "0 3 * * *")'),
        retention: obj({ daily: N("Daily snapshots to keep (default 7)", 0, 365), weekly: N("Weekly (default 4)", 0, 260), monthly: N("Monthly (default 6)", 0, 120) }),
        destinationId: S("Backup destination id, from list_backup_destinations"),
        dry_run: dryRun,
      },
      ["appId", "sources", "destinationId"],
    ),
    run: async (a, ctx) => {
      const user = caller(ctx);
      const app = await loadApp(ctx, str(a, "appId"), "app.manage");
      if (!can(user, "backup.policy")) throw new ToolError("You don't have permission to create backup policies");
      const kinds = [...new Set(Array.isArray(a.sources) ? a.sources.map(String) : [])].filter((s) => s === "databases" || s === "volumes").sort();
      if (!kinds.length) throw new ToolError('sources must list "databases" and/or "volumes"');
      const destinationId = str(a, "destinationId");
      const dest = await prisma.backupDestination.findUnique({ where: { id: destinationId }, select: { id: true, name: true } });
      if (!dest) throw new ToolError("Backup destination not found; list them with list_backup_destinations");
      const sources: Source[] = [];
      if (kinds.includes("databases")) {
        const { info } = await sourceInfoFor(app);
        if (!info.databases.length) throw new ToolError('DeployNow found no database service (postgres, mysql, mongo, redis) in this app; back up "volumes" instead');
        for (const d of info.databases) sources.push({ type: "db", engine: d.engine, container: d.container ?? `${app.slug}-${d.service}-1` });
      }
      if (kinds.includes("volumes")) sources.push({ type: "app", applicationId: app.id });
      const schedule = typeof a.schedule === "string" && a.schedule.trim() ? a.schedule.trim() : "0 3 * * *";
      let next: Date;
      try {
        next = nextRun(schedule);
      } catch (err) {
        throw new ToolError(`schedule: ${(err as Error).message}`);
      }
      const ret = (a.retention ?? {}) as Record<string, unknown>;
      const keep = (k: string, d: number) => (ret[k] === undefined ? d : num(ret, k, 0, 365, d));
      const name = `${app.name}: ${kinds.join(" + ")}`.slice(0, 80);
      const existing = await prisma.backupPolicy.findFirst({ where: { name, endpointId: app.endpointId, destinationId } });
      if (a.dry_run === true) return { dryRun: true, exists: !!existing, wouldCreate: { name, destination: dest.name, sources, schedule, nextRunAt: next } };
      if (existing) return { policyId: existing.id, nextRunAt: existing.nextRunAt, created: false };
      const p = (await call(policiesRoute.POST as Handler, ctx, "/backups/policies", {
        method: "POST",
        body: { name, endpointId: app.endpointId, destinationId, sources, schedule, mode: "live", keepDaily: keep("daily", 7), keepWeekly: keep("weekly", 4), keepMonthly: keep("monthly", 6) },
      })) as { id: string; nextRunAt: string | null };
      return { policyId: p.id, nextRunAt: p.nextRunAt, created: true, sources };
    },
  },
  {
    name: "delete_backup_policy",
    title: "Remove a backup policy",
    description: "Stop a backup policy. A person must confirm in DeployNow (existing snapshots stay in the bucket). Follow it with get_confirmation.",
    minRole: "operator",
    readOnly: false,
    destructive: true,
    inputSchema: obj({ policyId: S("Policy id, from list_backup_policies") }, ["policyId"]),
    run: async (a, ctx) => {
      const p = await policyForCaller(ctx, str(a, "policyId"));
      return confirmation(ctx, {
        action: "delete_backup_policy",
        projectId: ctx.audit?.projectId ?? "",
        payload: { policyId: p.id, summary: `Remove backup policy ${p.name} (its snapshots stay in the bucket)` },
        match: (x) => x.policyId === p.id,
      });
    },
  },
  // Project-limited connections only see and run the backups of their own apps
  {
    name: "list_backup_policies",
    title: "List backup policies",
    description: "Backup policies with what they back up, schedule, retention and last run.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ endpointId: S("Only this endpoint's policies (optional)") }),
    run: async (a, ctx) => {
      const list = (await call(policiesRoute.GET as Handler, ctx, "/backups/policies", { query: { endpointId: str(a, "endpointId", false) } })) as { endpointId: string | null; sources: unknown }[];
      const apps = await scopedApps(ctx);
      return apps ? list.filter((p) => policyWithin({ endpointId: p.endpointId, sources: JSON.stringify(p.sources) }, apps)) : list;
    },
  },
  {
    name: "list_backup_runs",
    title: "List backup runs",
    description: "Recent backup, prune, check, drill and restore runs, newest first.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ policyId: S("Only this policy's runs (optional)"), status: S("queued, running, success or failed (optional)"), limit: N("How many (default 20)", 1, 100) }),
    run: async (a, ctx) => {
      const policyId = str(a, "policyId", false);
      const status = str(a, "status", false);
      const limit = num(a, "limit", 1, 100, 20);
      const apps = await scopedApps(ctx);
      if (!apps) return call(runsRoute.GET as Handler, ctx, "/backups/runs", { query: { policyId, status, limit } });
      // A project-limited connection sees only the runs of its projects' policies
      const allowed = policyId
        ? [(await policyForCaller(ctx, policyId)).id]
        : (await prisma.backupPolicy.findMany({ select: { id: true, endpointId: true, sources: true } })).filter((p) => policyWithin(p, apps)).map((p) => p.id);
      const runs = await prisma.backupRun.findMany({ where: { policyId: { in: allowed }, ...(status ? { status } : {}) }, orderBy: { createdAt: "desc" }, take: limit });
      return runs.map((r) => serializeRun(r));
    },
  },
  {
    name: "get_backup_run",
    title: "Get a backup run",
    description: "One backup run with its log.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ runId: S("Run id, from list_backup_runs or run_backup") }, ["runId"]),
    run: async (a, ctx) => {
      const id = str(a, "runId");
      if (await scopedApps(ctx)) {
        const run = /^c[a-z0-9]{20,30}$/.test(id) ? await prisma.backupRun.findUnique({ where: { id }, select: { policyId: true } }) : null;
        if (!run?.policyId) throw new ToolError("Backup run not found");
        await policyForCaller(ctx, run.policyId).catch(() => {
          throw new ToolError("Backup run not found");
        });
      }
      return call(runRoute.GET as Handler, ctx, `/backups/runs/${id}`, { params: { id } });
    },
  },
  {
    name: "run_backup",
    title: "Back up now",
    description: "Run a backup policy now. Returns the run id; follow it with get_backup_run.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj({ policyId: S("Policy id, from list_backup_policies") }, ["policyId"]),
    run: async (a, ctx) => {
      const p = await policyForCaller(ctx, str(a, "policyId"));
      return call(policyRoute.POST as Handler, ctx, `/backups/policies/${p.id}`, { method: "POST", params: { id: p.id }, body: { action: "run" } });
    },
  },
];

/** A request the caller may follow: their own, in a project they can see. */
async function ownRequest(ctx: ToolContext, id: string) {
  const user = caller(ctx);
  const r = await loadRequest(id);
  if (!r || r.userId !== user.id || (r.projectId && !can(user, "project.view", { projectId: r.projectId }))) throw new ToolError("Request not found");
  note(ctx, r.projectId);
  return r;
}

