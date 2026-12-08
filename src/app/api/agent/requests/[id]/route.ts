/**
 * A person answers what an AI connection asked for (lib/agent/requests.ts):
 *
 *   GET   what is asked, for the /agent/requests/<id> page (no values)
 *   POST  env_secrets     { values: { KEY: "…" } }  generated keys are made here and
 *                         returned once in the response, for the person to copy
 *         registry_login  { name?, username, token, namespace? }
 *         confirm         { decision: "confirm" | "reject" }
 *
 * Only a person signed in to DeployNow (not a token or an AI connection) may
 * answer, after a fresh 2FA code when they use 2FA, and only with their own
 * rights: the step runs through the same route handler as in the UI.
 */
import { NextResponse } from "next/server";
import type { AgentRequest } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { readJson, requireStepUp, requireUser, type CurrentUser } from "@/lib/apiAuth";
import { audit, clientIp } from "@/lib/audit";
import { can } from "@/lib/rbac";
import { envForClient } from "@/lib/apps/env";
import { testRegistry } from "@/lib/registryAuth";
import { claimRequest, filledKeys, finishRequest, generateSecret, loadRequest, parseJson, releaseRequest, type SecretKey } from "@/lib/agent/requests";
import * as appRoute from "@/app/api/apps/[id]/route";
import * as deployRoute from "@/app/api/apps/[id]/deploy/route";
import * as domainsRoute from "@/app/api/apps/[id]/domains/route";
import * as policyRoute from "@/app/api/backups/policies/[id]/route";
import * as registriesRoute from "@/app/api/registries/route";

type Params = { params: Promise<{ id: string }> };

const MAX_VALUE = 64 * 1024;

async function context(r: AgentRequest) {
  const payload = parseJson<Record<string, unknown>>(r.payload, {});
  const app = r.applicationId
    ? await prisma.application.findUnique({ where: { id: r.applicationId }, select: { id: true, name: true, env: true, endpointId: true, environment: { select: { name: true, projectId: true } } } })
    : null;
  const projectId = app?.environment.projectId ?? r.projectId ?? (typeof payload.projectId === "string" ? payload.projectId : null);
  const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } }) : null;
  return { payload, app, project };
}

/** May this person answer the request? */
function mayAnswer(user: CurrentUser, r: AgentRequest, c: Awaited<ReturnType<typeof context>>): boolean {
  const projectId = c.project?.id;
  switch (r.kind) {
    case "env_secrets":
      return !!c.app && can(user, "app.env", { projectId });
    case "registry_login":
      if (c.payload.scope !== "shared") return r.userId === user.id;
      return projectId ? can(user, "project.admin", { projectId }) : can(user, "settings.manage");
    case "confirm":
      if (r.action === "first_deploy") return !!c.app && can(user, "app.deploy", { projectId });
      if (r.action === "remove_domain") return !!c.app && can(user, "app.manage", { projectId });
      if (r.action === "delete_backup_policy") return can(user, "backup.manage");
      return false;
    default:
      return false;
  }
}

async function load(id: string) {
  const gate = await requireUser();
  if (!gate.ok) return gate;
  const r = await loadRequest(id);
  if (!r) return { ok: false as const, response: NextResponse.json({ error: "Request not found" }, { status: 404 }) };
  const c = await context(r);
  const answer = mayAnswer(gate.user, r, c);
  // Seen by whoever can answer it, and by the person whose connection asked
  if (!answer && r.userId !== gate.user.id) return { ok: false as const, response: NextResponse.json({ error: "Request not found" }, { status: 404 }) };
  return { ok: true as const, user: gate.user, r, c, answer };
}

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  const g = await load(id);
  if (!g.ok) return g.response;
  const { r, c, answer, user } = g;
  const base = {
    id: r.id,
    kind: r.kind,
    status: r.status,
    action: r.action,
    message: r.message,
    connectionName: r.connectionName,
    requestedBy: r.userId === user.id ? "you" : ((await prisma.user.findUnique({ where: { id: r.userId }, select: { email: true } }))?.email ?? ""),
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    completedAt: r.completedAt,
    completedByEmail: r.completedByEmail,
    canAnswer: answer && !user.tokenId,
    project: c.project,
    app: c.app ? { id: c.app.id, name: c.app.name, environment: c.app.environment.name } : null,
  };
  if (r.kind === "env_secrets") {
    const keys = (c.payload.keys as SecretKey[]) ?? [];
    const { filled } = filledKeys(keys, c.app?.env ?? "[]");
    const current = new Map(envForClient(c.app?.env ?? "[]").map((e) => [e.key, e.kind]));
    return NextResponse.json({ ...base, keys: keys.map((k) => ({ ...k, filled: filled.includes(k.key), currentKind: current.get(k.key) ?? null })) });
  }
  if (r.kind === "registry_login") return NextResponse.json({ ...base, registry: c.payload.registry, scope: c.payload.scope, purpose: c.payload.purpose ?? "", result: parseJson(r.result, {}) });
  return NextResponse.json({ ...base, summary: c.payload.summary ?? "", result: parseJson(r.result, {}) });
}

/** Run a route handler in-process as the signed-in person. */
async function run(handler: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, url: string, method: string, params: Record<string, string>, body?: unknown) {
  const res = await handler(new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve(params) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const g = await load(id);
  if (!g.ok) return g.response;
  const { r, c, user, answer } = g;
  if (user.tokenId) return NextResponse.json({ error: "A person signed in to DeployNow answers this, not a token or an AI connection" }, { status: 403 });
  if (!answer) return NextResponse.json({ error: "You don't have permission to answer this request" }, { status: 403 });
  if (r.status !== "pending") return NextResponse.json({ error: `This request is ${r.status}` }, { status: 409 });
  const stepUp = requireStepUp(user);
  if (stepUp) return stepUp;
  const body = await readJson(request);
  const origin = new URL(request.url).origin;
  const actor = { id: user.id, email: user.email };
  const ip = clientIp(request);
  const projectId = c.project?.id ?? null;

  if (r.kind === "env_secrets") {
    const app = c.app!;
    const keys = (c.payload.keys as SecretKey[]) ?? [];
    const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
    const { filled } = filledKeys(keys, app.env);
    const set: { key: string; kind: "secret"; value: string }[] = [];
    const generated: { key: string; value: string }[] = [];
    for (const k of keys) {
      if (k.generate) {
        // Generated once: a generated key that is already there is kept
        if (filled.includes(k.key) && body.regenerate !== true) continue;
        const value = generateSecret(k.generate);
        set.push({ key: k.key, kind: "secret", value });
        generated.push({ key: k.key, value });
        continue;
      }
      const v = typeof values[k.key] === "string" ? (values[k.key] as string) : "";
      if (v.length > MAX_VALUE) return NextResponse.json({ error: `${k.key} is longer than 64 KB` }, { status: 400 });
      if (v) set.push({ key: k.key, kind: "secret", value: v });
      else if (!filled.includes(k.key)) return NextResponse.json({ error: `Enter a value for ${k.key}` }, { status: 400 });
    }
    if (!(await claimRequest(r.id))) return NextResponse.json({ error: "Someone already answered this request" }, { status: 409 });
    // The stored list, with secrets as null ("keep"), plus the new values
    const env = new Map(envForClient(app.env).map((e) => [e.key, { key: e.key, kind: e.kind, value: e.value }]));
    for (const s of set) env.set(s.key, s);
    const res = await run(appRoute.PATCH as never, `${origin}/api/apps/${app.id}`, "PATCH", { id: app.id }, { env: [...env.values()] });
    if (!res.ok) {
      await releaseRequest(r.id);
      return NextResponse.json({ error: String(res.data.error ?? "Couldn't save the values") }, { status: res.status });
    }
    await finishRequest(r.id, "completed", user.email, { filled: keys.map((k) => k.key) });
    await audit({ actor, ip, projectId, action: "agent.secrets_filled", targetType: "application", targetId: app.id, endpointId: app.endpointId, message: `${user.email} filled ${keys.length} secret${keys.length === 1 ? "" : "s"} of ${app.name} that ${r.connectionName} asked for`, details: keys.map((k) => k.key).join(", ") });
    return NextResponse.json({ status: "completed", generated });
  }

  if (r.kind === "registry_login") {
    const username = String(body.username ?? "").trim();
    const token = String(body.token ?? "");
    if (!username || !token) return NextResponse.json({ error: "Enter the user name and the token" }, { status: 400 });
    const scope = c.payload.scope === "shared" ? "shared" : "personal";
    const registry = String(c.payload.registry ?? "");
    const name = String(body.name ?? "").trim() || `${registry} (${c.project?.name ?? scope})`.slice(0, 60);
    if (!(await claimRequest(r.id))) return NextResponse.json({ error: "Someone already answered this request" }, { status: 409 });
    const res = await run(registriesRoute.POST as never, `${origin}/api/registries`, "POST", {}, {
      ownerType: scope,
      ...(scope === "shared" && c.project ? { projectId: c.project.id } : {}),
      name,
      host: registry,
      username,
      password: token,
      namespace: String(body.namespace ?? "").trim(),
    });
    if (!res.ok) {
      await releaseRequest(r.id);
      return NextResponse.json({ error: String(res.data.error ?? "Couldn't add the login") }, { status: res.status });
    }
    const registryId = String(res.data.id);
    const row = await prisma.registry.findUnique({ where: { id: registryId } });
    const test = row ? await testRegistry(row).catch(() => ({ ok: false, message: "Couldn't test it" })) : null;
    await finishRequest(r.id, "completed", user.email, { registryId });
    await audit({ actor, ip, projectId, action: "agent.registry_added", targetType: "registry", targetId: registryId, message: `${user.email} added registry login ${name} that ${r.connectionName} asked for` });
    return NextResponse.json({ status: "completed", registryId, test });
  }

  // Confirmations
  if (body.decision !== "confirm") {
    if (!(await claimRequest(r.id))) return NextResponse.json({ error: "Someone already answered this request" }, { status: 409 });
    await finishRequest(r.id, "rejected", user.email);
    await audit({ actor, ip, projectId, action: "agent.rejected", targetType: "agent_request", targetId: r.id, message: `${user.email} rejected: ${String(c.payload.summary ?? r.action)}` });
    return NextResponse.json({ status: "rejected" });
  }
  if (!(await claimRequest(r.id))) return NextResponse.json({ error: "Someone already answered this request" }, { status: 409 });
  let res;
  if (r.action === "first_deploy") {
    const appId = String(c.payload.appId);
    res = await run(deployRoute.POST as never, `${origin}/api/apps/${appId}/deploy`, "POST", { id: appId }, c.payload.commitSha ? { commitSha: c.payload.commitSha } : {});
  } else if (r.action === "remove_domain") {
    const appId = String(c.payload.appId);
    res = await run(domainsRoute.DELETE as never, `${origin}/api/apps/${appId}/domains?domainId=${encodeURIComponent(String(c.payload.domainId))}`, "DELETE", { id: appId });
  } else {
    const policyId = String(c.payload.policyId);
    res = await run(policyRoute.DELETE as never, `${origin}/api/backups/policies/${policyId}`, "DELETE", { id: policyId });
  }
  if (!res.ok) {
    const error = String(res.data.error ?? `Failed (${res.status})`);
    await finishRequest(r.id, "failed", user.email, { error });
    return NextResponse.json({ error }, { status: res.status });
  }
  const result = r.action === "first_deploy" ? { deploymentId: res.data.id, appId: c.payload.appId } : { done: true };
  await finishRequest(r.id, "completed", user.email, result);
  await audit({ actor, ip, projectId, action: "agent.confirmed", targetType: "agent_request", targetId: r.id, message: `${user.email} confirmed for ${r.connectionName}: ${String(c.payload.summary ?? r.action)}` });
  return NextResponse.json({ status: "completed", result });
}
