/**
 * Things an AI connection asks a person to do in DeployNow (AgentRequest rows):
 *
 *   env_secrets     the person types secret values (or lets DeployNow generate
 *                   them) on a DeployNow page; the agent only learns which keys
 *                   are filled
 *   registry_login  the person adds a registry user and token
 *   confirm         the person approves a step the agent may not take alone
 *                   (first deploy, removing a domain, removing a backup policy)
 *
 * No value a person types ever goes into a request row, a tool result, the
 * audit log or the agent's conversation.
 */
import crypto from "crypto";
import type { AgentRequest } from "@prisma/client";
import { prisma } from "../prisma";
import type { CurrentUser } from "../apiAuth";
import { readStoredEnv } from "../apps/env";

export const REQUEST_KINDS = ["env_secrets", "registry_login", "confirm"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const CONFIRM_ACTIONS = ["first_deploy", "remove_domain", "delete_backup_policy"] as const;
export type ConfirmAction = (typeof CONFIRM_ACTIONS)[number];

/** How long a person has to answer. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** Open requests one connection may have at once, so an agent can't flood people with links. */
export const MAX_OPEN_REQUESTS = 25;

export const GENERATORS = ["base64-32", "hex-24", "uuid"] as const;
export type Generator = (typeof GENERATORS)[number];

export function generateSecret(kind: Generator): string {
  switch (kind) {
    case "base64-32":
      return crypto.randomBytes(32).toString("base64");
    case "hex-24":
      return crypto.randomBytes(24).toString("hex");
    case "uuid":
      return crypto.randomUUID();
  }
}

export interface SecretKey {
  key: string;
  hint?: string;
  generate?: Generator;
}

export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** The connection a call came through: "oauth:<grant>" or "token:<api token>", and a name to show. */
export function connectionOf(user: Pick<CurrentUser, "oauth" | "tokenId" | "sid">): { id: string; name: string } {
  if (user.oauth) return { id: `oauth:${user.oauth.grantId}`, name: user.oauth.clientName };
  if (user.tokenId) return { id: `token:${user.tokenId}`, name: "API token" };
  return { id: `session:${user.sid}`, name: "DeployNow" };
}

export function requestUrl(origin: string, id: string): string {
  return `${origin.replace(/\/+$/, "")}/agent/requests/${id}`;
}

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    const v = JSON.parse(raw || "");
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export async function createRequest(input: {
  kind: RequestKind;
  user: CurrentUser;
  projectId?: string | null;
  applicationId?: string | null;
  action?: ConfirmAction | "";
  payload: Record<string, unknown>;
  message?: string;
}): Promise<AgentRequest> {
  const conn = connectionOf(input.user);
  const open = await prisma.agentRequest.count({ where: { connection: conn.id, status: "pending", expiresAt: { gt: new Date() } } });
  if (open >= MAX_OPEN_REQUESTS) throw new RequestError(`This connection already has ${open} open requests; wait for a person to answer them`, 429);
  return prisma.agentRequest.create({
    data: {
      kind: input.kind,
      userId: input.user.id,
      connection: conn.id,
      connectionName: conn.name.slice(0, 120),
      projectId: input.projectId ?? null,
      applicationId: input.applicationId ?? null,
      action: input.action ?? "",
      payload: JSON.stringify(input.payload),
      message: (input.message ?? "").slice(0, 1000),
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    },
  });
}

/** A request with its expiry applied. */
export async function loadRequest(id: string): Promise<AgentRequest | null> {
  if (!/^c[a-z0-9]{20,30}$/.test(id)) return null;
  const r = await prisma.agentRequest.findUnique({ where: { id } });
  if (r && r.status === "pending" && r.expiresAt.getTime() < Date.now()) {
    return prisma.agentRequest.update({ where: { id }, data: { status: "expired" } });
  }
  return r;
}

/** Keys of an env_secrets request that the app has a value for now (a secret or a Vault reference). */
export function filledKeys(keys: SecretKey[], envJson: string): { filled: string[]; missing: string[] } {
  const env = new Map(readStoredEnv(envJson).map((e) => [e.key, e]));
  const filled: string[] = [];
  const missing: string[] = [];
  for (const k of keys) {
    const e = env.get(k.key);
    if (e && (e.kind === "secret" || e.kind === "vault") && e.value) filled.push(k.key);
    else missing.push(k.key);
  }
  return { filled, missing };
}

/** What the agent may know about a request: its state, never a value. */
export async function requestStatus(r: AgentRequest, origin: string) {
  const base = { requestId: r.id, kind: r.kind, status: r.status, url: requestUrl(origin, r.id), expiresAt: r.expiresAt, completedAt: r.completedAt };
  const payload = parseJson<Record<string, unknown>>(r.payload, {});
  const result = parseJson<Record<string, unknown>>(r.result, {});
  if (r.kind === "env_secrets") {
    const keys = (payload.keys as SecretKey[]) ?? [];
    const app = r.applicationId ? await prisma.application.findUnique({ where: { id: r.applicationId }, select: { env: true } }) : null;
    const { filled, missing } = filledKeys(keys, app?.env ?? "[]");
    return { ...base, appId: r.applicationId, filled, missing };
  }
  if (r.kind === "registry_login") {
    return { ...base, registry: payload.registry, scope: payload.scope, ...(result.registryId ? { registryLoginId: result.registryId } : {}) };
  }
  return { ...base, action: r.action, summary: payload.summary ?? "", ...(Object.keys(result).length ? { result } : {}) };
}

/** Pending requests of the same kind for the same thing, so asking twice returns the first. */
export async function findOpenRequest(where: { kind: RequestKind; connection: string; applicationId?: string | null; action?: string; match: (payload: Record<string, unknown>) => boolean }) {
  const rows = await prisma.agentRequest.findMany({
    where: { kind: where.kind, connection: where.connection, status: "pending", expiresAt: { gt: new Date() }, ...(where.applicationId ? { applicationId: where.applicationId } : {}), ...(where.action ? { action: where.action } : {}) },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return rows.find((r) => where.match(parseJson(r.payload, {}))) ?? null;
}

/** Take a pending request for answering; false if someone else answered it first. */
export async function claimRequest(id: string): Promise<boolean> {
  const res = await prisma.agentRequest.updateMany({ where: { id, status: "pending", expiresAt: { gt: new Date() } }, data: { status: "processing" } });
  return res.count === 1;
}

/** Put a claimed request back, when the answer couldn't be used (e.g. a wrong token). */
export async function releaseRequest(id: string) {
  await prisma.agentRequest.updateMany({ where: { id, status: "processing" }, data: { status: "pending" } });
}

export async function finishRequest(id: string, status: "completed" | "rejected" | "failed", by: string, result: Record<string, unknown> = {}) {
  await prisma.agentRequest.updateMany({
    where: { id, status: "processing" },
    data: { status, completedAt: new Date(), completedByEmail: by, result: JSON.stringify(result) },
  });
}
