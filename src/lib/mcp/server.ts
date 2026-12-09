/**
 * A stateless MCP server over Streamable HTTP (JSON responses, no SSE stream).
 *
 * Every POST is one JSON-RPC message (or a batch, for 2025-03-26 clients) and
 * gets one JSON answer. There are no sessions: each request carries its own
 * bearer token, so any DeployNow replica can answer it.
 */
import { audit, clientIp } from "../audit";
import type { CurrentUser } from "../apiAuth";
import { auditArgs, auditDetails, MarkdownResult, ToolError, toolsFor, type ToolContext } from "./tools";
import { GUIDE_RESOURCE_PREFIX, GUIDE_TOPICS, guideMarkdown, guideTopic, prepareAppInstructions } from "../guide";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];
const VERSION = "2.0";

const INSTRUCTIONS = `DeployNow manages Docker hosts ("endpoints"), apps grouped in projects and environments, deployments, backups and scheduled tasks.
Start with list_endpoints or list_projects to find ids. Deploys and backups run in the background: they return an id to follow with get_deployment or get_backup_run.
Confirm with the user before stopping or killing containers, rolling back, or changing environment variables. Secret values are never shown, even to admins, and no tool accepts one: ask the person for secrets with request_env_secrets (and for registry tokens with request_registry_login), which give them a DeployNow link.
To set up a new service: create_project, create_app (checks the repository, compose policy and images; use dry_run first), set_app_env for plain values, request_env_secrets for secrets, add_domain, create_backup_policy, get_app_readiness, then deploy_app. The first deploy, remove_domain and delete_backup_policy return confirmationRequired with a link for the person; follow those with get_confirmation.
You act as the person who connected you, limited to the access they granted; a 403 means that person or this connection may not do it.
When the user asks to prepare, dockerize or set up a project for DeployNow, call prepare_app_for_deploynow first and follow its instructions in their repository. For how-to questions about DeployNow, use get_guide.`;

export const PREPARE_PROMPT = "prepare_app_for_deploynow";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

type RpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const ok = (id: RpcRequest["id"], result: unknown): RpcResponse => ({ jsonrpc: "2.0", id: id ?? null, result });
const fail = (id: RpcRequest["id"], code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function negotiateVersion(asked: unknown): string {
  return typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL;
}

async function handleOne(msg: RpcRequest, user: CurrentUser, ctx: ToolContext): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return fail(msg?.id, -32600, "Invalid JSON-RPC request");
  }
  const isNotification = msg.id === undefined;
  // Notifications (initialized, cancelled, …) need no answer
  if (isNotification) return null;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  switch (msg.method) {
    case "initialize":
      return ok(msg.id, {
        protocolVersion: negotiateVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: "deploynow", title: "DeployNow", version: VERSION },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, {
        tools: toolsFor(user).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, idempotentHint: t.idempotent ?? t.readOnly, openWorldHint: false },
        })),
      });
    case "tools/call":
      return ok(msg.id, await callTool(String(params.name ?? ""), (params.arguments as Record<string, unknown>) ?? {}, user, ctx));
    case "resources/list":
      return ok(msg.id, {
        resources: GUIDE_TOPICS.map((t) => ({ uri: GUIDE_RESOURCE_PREFIX + t.slug, name: t.slug, title: t.title, description: t.summary, mimeType: "text/markdown" })),
      });
    case "resources/templates/list":
      return ok(msg.id, { resourceTemplates: [] });
    case "resources/read": {
      const uri = typeof params.uri === "string" ? params.uri : "";
      const topic = uri.startsWith(GUIDE_RESOURCE_PREFIX) ? guideTopic(uri.slice(GUIDE_RESOURCE_PREFIX.length)) : undefined;
      if (!topic) return fail(msg.id, -32002, "Resource not found");
      return ok(msg.id, { contents: [{ uri, mimeType: "text/markdown", text: guideMarkdown(topic, ctx.origin) }] });
    }
    case "prompts/list":
      return ok(msg.id, {
        prompts: [
          {
            name: PREPARE_PROMPT,
            title: "Prepare this app for DeployNow",
            description: "Make the repository you are working in deployable with DeployNow: Dockerfile, health check, CI image build, compose file, .env.example and DEPLOY.md.",
            arguments: [{ name: "notes", description: "Anything special about this app (stack, services, port, monorepo layout)", required: false }],
          },
        ],
      });
    case "prompts/get": {
      if (params.name !== PREPARE_PROMPT) return fail(msg.id, -32602, `Unknown prompt: ${String(params.name ?? "").slice(0, 80)}`);
      const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
      const notes = typeof args.notes === "string" ? args.notes : "";
      return ok(msg.id, {
        description: "Prepare this app for DeployNow",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Prepare the repository we are working in for deployment with DeployNow (${ctx.origin}). Follow these instructions step by step, then give me the short report from the last step.\n\n${prepareAppInstructions(ctx.origin, notes)}`,
            },
          },
        ],
      });
    }
    default:
      return fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

async function callTool(name: string, args: Record<string, unknown>, user: CurrentUser, ctx: ToolContext) {
  const tool = toolsFor(user).find((t) => t.name === name);
  const via = user.oauth?.clientName ?? "an API token";
  const base = { actor: { id: user.id, email: user.email }, ip: clientIp(ctx.request), action: "mcp.tool_call", targetType: "mcp_tool", targetId: name, via: `mcp:${via}` };
  const callCtx: ToolContext = { ...ctx, user, audit: {} };
  if (!tool) {
    await audit({ ...base, outcome: "failure", message: `${user.email} tried unknown or unavailable AI tool ${name.slice(0, 80)} via ${via}` });
    return { isError: true, content: [{ type: "text", text: `Unknown tool or not allowed for this connection: ${name}` }] };
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
  try {
    const data = await tool.run(args, callCtx);
    await audit({ ...base, projectId: callCtx.audit?.projectId ?? null, message: `${user.email} ran ${name} via ${via}`, details: auditDetails(name, args, data, callCtx) });
    if (data instanceof MarkdownResult) return { content: [{ type: "text", text: data.text }] };
    const text = JSON.stringify(data, null, 1) ?? "null";
    return {
      content: [{ type: "text", text: text.length > 200_000 ? text.slice(0, 200_000) + "\n…(truncated)" : text }],
      ...(data && typeof data === "object" && !Array.isArray(data) ? { structuredContent: data } : {}),
    };
  } catch (err) {
    const message = err instanceof ToolError ? err.message : "Internal error";
    if (!(err instanceof ToolError)) console.error(`[mcp] ${name} failed:`, err instanceof Error ? err.message : err);
    await audit({ ...base, projectId: callCtx.audit?.projectId ?? null, outcome: "failure", message: `${user.email} ran ${name} via ${via}: ${message}`.slice(0, 1000), details: auditArgs(name, args) });
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

/** Handle a parsed POST body: one message or a batch. Returns null when there's nothing to send back (202). */
export async function handleRpc(body: unknown, user: CurrentUser, ctx: ToolContext): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (!body.length) return fail(null, -32600, "Empty batch");
    const out = (await Promise.all(body.slice(0, 50).map((m) => handleOne(m as RpcRequest, user, ctx)))).filter((r): r is RpcResponse => r !== null);
    return out.length ? out : null;
  }
  return handleOne(body as RpcRequest, user, ctx);
}
