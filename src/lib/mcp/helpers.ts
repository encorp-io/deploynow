/** Shared pieces of the MCP tools: calling route handlers in-process, argument parsing and JSON schemas. */
import type { CurrentUser } from "../apiAuth";
import type { Role } from "../rbac";

// Route handlers type their params precisely; here they are called generically
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Handler = (req: Request, ctx: { params: Promise<any> }) => Promise<Response> | Response;
export type JsonSchema = Record<string, unknown>;

export interface ToolContext {
  /** The MCP request, whose headers (Authorization, client IP) are passed on */
  request: Request;
  origin: string;
  /** Who is calling: the person behind the connection, capped at its role and projects */
  user?: CurrentUser;
  /** Filled in by a tool for its audit event: the project it touched and a short result */
  audit?: { projectId?: string | null; result?: unknown };
}

/** The caller, or an error when a tool runs outside an MCP request. */
export function caller(ctx: ToolContext): CurrentUser {
  if (!ctx.user) throw new ToolError("Not signed in");
  return ctx.user;
}

export class ToolError extends Error {}

/** A tool result that is Markdown for the assistant to read, sent as text rather than JSON. */
export class MarkdownResult {
  constructor(readonly text: string) {}
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** The lowest role that can use the tool; the route handler checks again */
  minRole: Role;
  readOnly: boolean;
  destructive?: boolean;
  /** Calling it twice with the same input returns the same object (create tools are idempotent by name) */
  idempotent?: boolean;
  inputSchema: JsonSchema;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

const FORWARD = ["authorization", "x-real-ip", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "host", "user-agent"];

/** Call a route handler in-process and return its JSON, or throw its error message. */
export async function call(
  handler: Handler | undefined,
  ctx: ToolContext,
  path: string,
  opts: { method?: string; params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown } = {},
): Promise<unknown> {
  if (!handler) throw new ToolError("That operation isn't available");
  const url = new URL(`/api${path}`, ctx.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const headers = new Headers();
  for (const h of FORWARD) {
    const v = ctx.request.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(url, { method: opts.method ?? "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = data && typeof data === "object" && "error" in data ? String((data as { error: unknown }).error) : `Request failed (${res.status})`;
    throw new ToolError(msg);
  }
  return data;
}

// ── argument helpers ──────────────────────────────────────────────────────────

export function str(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new ToolError(`${key} is required`);
    return "";
  }
  if (typeof v !== "string" && typeof v !== "number") throw new ToolError(`${key} must be a string`);
  const s = String(v).trim();
  if (s.length > 200 || /[/?#\\]/.test(s)) throw new ToolError(`${key} is not a valid id`);
  return s;
}

export function num(args: Record<string, unknown>, key: string, min: number, max: number, dflt: number): number {
  const v = args[key];
  if (v === undefined || v === null || v === "") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ToolError(`${key} must be a number`);
  return Math.min(max, Math.max(min, Math.round(n)));
}

export const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
export const S = (description: string): JsonSchema => ({ type: "string", description });
export const N = (description: string, minimum: number, maximum: number): JsonSchema => ({ type: "integer", description, minimum, maximum });

export const endpointId = S("Endpoint id, from list_endpoints");
export const containerId = S("Container id or name, from list_containers");
export const appId = S("App id, from list_projects");
export const deploymentId = S("Deployment id, from list_deployments");

/** Downsample metric series so a week of samples doesn't flood the conversation. */
export function thin<T>(rows: T[], max = 60): T[] {
  if (rows.length <= max) return rows;
  const step = rows.length / max;
  return Array.from({ length: max }, (_, i) => rows[Math.floor(i * step)]).concat(rows[rows.length - 1]);
}

