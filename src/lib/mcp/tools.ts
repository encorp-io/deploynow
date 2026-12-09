/**
 * The tools DeployNow offers AI assistants over MCP.
 *
 * Each tool calls the same route handler the REST API and the UI use, inside the
 * MCP request, so it gets the same permission checks, validation and audit
 * events. Nothing here talks to Docker or the database directly. The caller's
 * identity comes from the MCP request's own Authorization header, which the
 * route handlers read.
 *
 * Left out on purpose: deleting anything, revealing secrets, exec, restores,
 * and changing users or settings. Those stay with a person in the UI.
 */
import { normalizeRole, roleAtLeast, type Role } from "../rbac";
import * as endpointsRoute from "@/app/api/endpoints/route";
import * as containersRoute from "@/app/api/endpoints/[id]/containers/route";
import * as containerRoute from "@/app/api/endpoints/[id]/containers/[cid]/route";
import * as logsRoute from "@/app/api/endpoints/[id]/containers/[cid]/logs/route";
import * as statsRoute from "@/app/api/endpoints/[id]/containers/[cid]/stats/route";
import * as metricsRoute from "@/app/api/endpoints/[id]/metrics/route";
import * as projectsRoute from "@/app/api/projects/route";
import * as appRoute from "@/app/api/apps/[id]/route";
import * as deployRoute from "@/app/api/apps/[id]/deploy/route";
import * as deploymentsRoute from "@/app/api/apps/[id]/deployments/route";
import * as deploymentRoute from "@/app/api/apps/[id]/deployments/[depId]/route";
import * as monitoringRoute from "@/app/api/monitoring/route";
import * as policiesRoute from "@/app/api/backups/policies/route";
import * as policyRoute from "@/app/api/backups/policies/[id]/route";
import * as runsRoute from "@/app/api/backups/runs/route";
import * as runRoute from "@/app/api/backups/runs/[id]/route";
import * as tasksRoute from "@/app/api/tasks/route";
import * as taskRoute from "@/app/api/tasks/[id]/route";
import * as activityRoute from "@/app/api/activity/route";
import { GUIDE_TOPICS, guideMarkdown, guideTopic, prepareAppInstructions } from "../guide";

import { appId, call, containerId, deploymentId, endpointId, MarkdownResult, N, num, obj, S, str, thin, ToolError, type Handler, type Tool, type ToolContext } from "./helpers";
import { AGENT_TOOLS, secretValue } from "./agentTools";
import { looksSecret } from "../apps/dotenv";

export { MarkdownResult, ToolError, type Tool, type ToolContext } from "./helpers";

// ── the tools ─────────────────────────────────────────────────────────────────

const BASE_TOOLS: Tool[] = [
  {
    name: "prepare_app_for_deploynow",
    title: "Prepare an app for DeployNow",
    description:
      "Get DeployNow's instructions for making a repository deployable: the Dockerfile, health check, GitHub Actions image build, docker-compose rules, .env.example and DEPLOY.md it needs. Call this first whenever the user asks to prepare, dockerize, containerize or set up a project for deploying with DeployNow, then follow the instructions in their repository.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ notes: S("Optional: anything the user said about this app (stack, services, port, monorepo layout), added to the instructions") }),
    run: async (a, ctx) => {
      const notes = typeof a.notes === "string" ? a.notes : "";
      return new MarkdownResult(prepareAppInstructions(ctx.origin, notes));
    },
  },
  {
    name: "get_guide",
    title: "Read the DeployNow guide",
    description:
      "Read DeployNow's user guide: how apps, deploys, variables and secrets, domains, volumes and backups, registries, auto-update, monitoring and the API work. Without a topic, lists the topics. Use it to answer how-to questions about DeployNow.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ topic: { type: "string", description: "Topic slug from the list", enum: GUIDE_TOPICS.map((t) => t.slug) } }),
    run: async (a, ctx) => {
      const slug = typeof a.topic === "string" ? a.topic.trim() : "";
      if (!slug) return { topics: GUIDE_TOPICS.map((t) => ({ topic: t.slug, title: t.title, summary: t.summary })) };
      const topic = guideTopic(slug);
      if (!topic) throw new ToolError(`Unknown topic ${slug.slice(0, 60)}. Call get_guide without a topic to list them.`);
      return new MarkdownResult(guideMarkdown(topic, ctx.origin));
    },
  },
  {
    name: "list_endpoints",
    title: "List endpoints",
    description: "List the Docker hosts (endpoints) DeployNow manages, with their status and Docker details.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({}),
    run: (_a, ctx) => call(endpointsRoute.GET as Handler, ctx, "/endpoints"),
  },
  {
    name: "list_containers",
    title: "List containers",
    description: "List every container on an endpoint, running or not, with image, state, ports and compose project.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ endpointId }, ["endpointId"]),
    run: (a, ctx) => call(containersRoute.GET as Handler, ctx, `/endpoints/${str(a, "endpointId")}/containers`, { params: { id: str(a, "endpointId") } }),
  },
  {
    name: "inspect_container",
    title: "Inspect a container",
    description: "Show one container's state, health, restart count, command, ports, mounts and networks. Environment variable names are listed; their values are always hidden.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ endpointId, containerId }, ["endpointId", "containerId"]),
    run: async (a, ctx) => {
      const id = str(a, "endpointId");
      const cid = str(a, "containerId");
      const data = (await call(containerRoute.GET as Handler, ctx, `/endpoints/${id}/containers/${cid}`, { params: { id, cid } })) as Record<string, unknown>;
      // Env values can hold secrets: an AI app never sees them
      if (Array.isArray(data.env)) data.env = (data.env as { key: string }[]).map((e) => ({ key: e.key, value: null }));
      data.envHidden = true;
      return data;
    },
  },
  {
    name: "container_stats",
    title: "Container resource usage",
    description: "Current CPU, memory, network and disk I/O of one running container.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ endpointId, containerId }, ["endpointId", "containerId"]),
    run: (a, ctx) => {
      const id = str(a, "endpointId");
      const cid = str(a, "containerId");
      return call(statsRoute.GET as Handler, ctx, `/endpoints/${id}/containers/${cid}/stats`, { params: { id, cid } });
    },
  },
  {
    name: "host_metrics",
    title: "Host metrics",
    description: "CPU load, memory and disk use of an endpoint over the last hours (at most 60 points).",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ endpointId, hours: N("How many hours back, 1 to 168 (default 24)", 1, 168) }, ["endpointId"]),
    run: async (a, ctx) => {
      const id = str(a, "endpointId");
      const rows = (await call(metricsRoute.GET as Handler, ctx, `/endpoints/${id}/metrics`, { params: { id }, query: { hours: num(a, "hours", 1, 168, 24) } })) as unknown[];
      return thin(rows);
    },
  },
  {
    name: "list_projects",
    title: "List projects and apps",
    description: "List projects with their environments and the apps in each, including app ids, status and endpoint.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({}),
    run: (_a, ctx) => call(projectsRoute.GET as Handler, ctx, "/projects"),
  },
  {
    name: "get_app",
    title: "Get an app",
    description: "Show an app's source, image, domains, ports, volumes, status, live containers and environment variables. Secret values are never included.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ appId }, ["appId"]),
    run: (a, ctx) => call(appRoute.GET as Handler, ctx, `/apps/${str(a, "appId")}`, { params: { id: str(a, "appId") } }),
  },
  {
    name: "list_deployments",
    title: "List deployments",
    description: "An app's recent deployments, newest first, with status, trigger, commit and who started them.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({ appId, limit: N("How many (default 20)", 1, 100) }, ["appId"]),
    run: (a, ctx) => call(deploymentsRoute.GET as Handler, ctx, `/apps/${str(a, "appId")}/deployments`, { params: { id: str(a, "appId") }, query: { limit: num(a, "limit", 1, 100, 20) } }),
  },
  {
    name: "get_monitoring",
    title: "Alerts and host usage",
    description: "Active and recent alerts (disk, memory, crash loops, unreachable hosts) and current host usage.",
    minRole: "viewer",
    readOnly: true,
    inputSchema: obj({}),
    run: (_a, ctx) => call(monitoringRoute.GET as Handler, ctx, "/monitoring"),
  },

  // ── operator ──
  {
    name: "get_deployment",
    title: "Get a deployment and its log",
    description: "One deployment's status and build/deploy log. Secrets are masked in the log. Pass offset to read on from where a previous call stopped.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ appId, deploymentId, offset: N("Log byte offset to continue from", 0, 1e9) }, ["appId", "deploymentId"]),
    run: (a, ctx) => {
      const id = str(a, "appId");
      const depId = str(a, "deploymentId");
      return call(deploymentRoute.GET as Handler, ctx, `/apps/${id}/deployments/${depId}`, { params: { id, depId }, query: { offset: num(a, "offset", 0, 1e9, 0) } });
    },
  },
  {
    name: "container_logs",
    title: "Container logs",
    description: "The last lines of a container's stdout and stderr.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ endpointId, containerId, tail: N("How many lines (default 200, at most 2000)", 1, 2000), timestamps: { type: "boolean", description: "Prefix each line with its time" } }, ["endpointId", "containerId"]),
    run: (a, ctx) => {
      const id = str(a, "endpointId");
      const cid = str(a, "containerId");
      return call(logsRoute.GET as Handler, ctx, `/endpoints/${id}/containers/${cid}/logs`, { params: { id, cid }, query: { tail: num(a, "tail", 1, 2000, 200), timestamps: a.timestamps ? "1" : "" } });
    },
  },
  {
    name: "control_container",
    title: "Start, stop or restart a container",
    description: "Start, stop, restart, pause, unpause or kill a container.",
    minRole: "operator",
    readOnly: false,
    destructive: true,
    inputSchema: obj({ endpointId, containerId, action: { type: "string", enum: ["start", "stop", "restart", "pause", "unpause", "kill"] } }, ["endpointId", "containerId", "action"]),
    run: (a, ctx) => {
      const id = str(a, "endpointId");
      const cid = str(a, "containerId");
      return call(containerRoute.POST as Handler, ctx, `/endpoints/${id}/containers/${cid}`, { method: "POST", params: { id, cid }, body: { action: str(a, "action") } });
    },
  },
  {
    name: "rollback_app",
    title: "Roll back an app",
    description: "Roll an app back to an earlier successful deployment. Returns the queued rollback deployment.",
    minRole: "operator",
    readOnly: false,
    destructive: true,
    inputSchema: obj({ appId, deploymentId: S("The successful deployment to go back to, from list_deployments") }, ["appId", "deploymentId"]),
    run: (a, ctx) => {
      const id = str(a, "appId");
      const depId = str(a, "deploymentId");
      return call(deploymentRoute.POST as Handler, ctx, `/apps/${id}/deployments/${depId}`, { method: "POST", params: { id, depId }, body: { action: "rollback" } });
    },
  },
  {
    name: "cancel_deployment",
    title: "Cancel a deployment",
    description: "Cancel a queued or running deployment.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj({ appId, deploymentId }, ["appId", "deploymentId"]),
    run: (a, ctx) => {
      const id = str(a, "appId");
      const depId = str(a, "deploymentId");
      return call(deploymentRoute.POST as Handler, ctx, `/apps/${id}/deployments/${depId}`, { method: "POST", params: { id, depId }, body: { action: "cancel" } });
    },
  },
  {
    name: "list_backup_policies",
    title: "List backup policies",
    description: "Backup policies with what they back up, schedule, retention and last run.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ endpointId: S("Only this endpoint's policies (optional)") }),
    run: (a, ctx) => call(policiesRoute.GET as Handler, ctx, "/backups/policies", { query: { endpointId: str(a, "endpointId", false) } }),
  },
  {
    name: "list_backup_runs",
    title: "List backup runs",
    description: "Recent backup, prune, check, drill and restore runs, newest first.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ policyId: S("Only this policy's runs (optional)"), status: S("queued, running, success or failed (optional)"), limit: N("How many (default 20)", 1, 100) }),
    run: (a, ctx) => call(runsRoute.GET as Handler, ctx, "/backups/runs", { query: { policyId: str(a, "policyId", false), status: str(a, "status", false), limit: num(a, "limit", 1, 100, 20) } }),
  },
  {
    name: "get_backup_run",
    title: "Get a backup run",
    description: "One backup run with its log.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ runId: S("Run id, from list_backup_runs or run_backup") }, ["runId"]),
    run: (a, ctx) => call(runRoute.GET as Handler, ctx, `/backups/runs/${str(a, "runId")}`, { params: { id: str(a, "runId") } }),
  },
  {
    name: "run_backup",
    title: "Back up now",
    description: "Run a backup policy now. Returns the run id; follow it with get_backup_run.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj({ policyId: S("Policy id, from list_backup_policies") }, ["policyId"]),
    run: (a, ctx) => call(policyRoute.POST as Handler, ctx, `/backups/policies/${str(a, "policyId")}`, { method: "POST", params: { id: str(a, "policyId") }, body: { action: "run" } }),
  },
  {
    name: "list_tasks",
    title: "List scheduled tasks",
    description: "Scheduled tasks with their schedule, command and last result.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({}),
    run: (_a, ctx) => call(tasksRoute.GET as Handler, ctx, "/tasks"),
  },
  {
    name: "run_task",
    title: "Run a task now",
    description: "Run a scheduled task now, outside its schedule.",
    minRole: "operator",
    readOnly: false,
    inputSchema: obj({ taskId: S("Task id, from list_tasks") }, ["taskId"]),
    run: (a, ctx) => call(taskRoute.POST as Handler, ctx, `/tasks/${str(a, "taskId")}`, { method: "POST", params: { id: str(a, "taskId") } }),
  },
  {
    name: "list_activity",
    title: "Audit log",
    description: "Search DeployNow's audit log: who did what, when, from where, and whether it worked.",
    minRole: "operator",
    readOnly: true,
    inputSchema: obj({ search: S("Text to look for (optional)"), action: S("An action such as app.deploy_queued or mcp.tool_call (optional)"), limit: N("How many (default 30)", 1, 100) }),
    run: (a, ctx) => call(activityRoute.GET as Handler, ctx, "/activity", { query: { search: typeof a.search === "string" ? a.search.slice(0, 200) : "", action: str(a, "action", false), limit: num(a, "limit", 1, 100, 30) } }),
  },

];

/** Every tool: the agent tools (lib/mcp/agentTools.ts) replace base tools of the same name. */
export const TOOLS: Tool[] = [...BASE_TOOLS.filter((t) => !AGENT_TOOLS.some((a) => a.name === t.name)), ...AGENT_TOOLS];

/** The highest role a caller acts with anywhere: their capped instance role or any capped binding. */
export function reachRole(user: { role: string; bindings: { role: string }[] }): Role {
  let r = normalizeRole(user.role);
  for (const b of user.bindings) if (roleAtLeast(normalizeRole(b.role), r)) r = normalizeRole(b.role);
  return r;
}

/** The tools a caller can use at all. The route handlers still check each call against the exact project or endpoint. */
export function toolsFor(user: { role: string; bindings: { role: string }[] }): Tool[] {
  const r = reachRole(user);
  return TOOLS.filter((t) => roleAtLeast(r, t.minRole));
}

/** Arguments and a short result for the audit log ("What the agent did"). Values of variables never go in. */
export function auditDetails(tool: string, args: Record<string, unknown>, data: unknown, ctx: ToolContext): string {
  const input = auditArgs(tool, args);
  if (TOOLS.find((t) => t.name === tool)?.readOnly) return input;
  let result = ctx.audit?.result;
  if (result === undefined && data && typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    // Ids and states only: enough to say what happened, never a listing of values
    result = Object.fromEntries(Object.entries(d).filter(([k, v]) => /(Id|^id|status|created|confirmationRequired|dryRun|valid|updated|changed)$/.test(k) && (typeof v !== "object" || Array.isArray(v))));
  }
  let parsed: unknown = input;
  try {
    parsed = JSON.parse(input);
  } catch {
    /* cut off at 2000 characters: keep the text */
  }
  return JSON.stringify({ input: parsed, ...(result !== undefined ? { result } : {}) }).slice(0, 4000);
}

/** Tool arguments as they go into the audit log: secret values never do. */
/** Field names whose value is never written to the audit log, whatever the tool. */
const REDACTED_FIELDS = /^(value|values|password|passwd|token|secret|secrets|credentials?|private_?key|access_?key(_?id)?|secret_?key|api_?key)$/i;

/**
 * A tool's input for the audit log, without secrets: any field named like a
 * value or credential, any field whose name looks like a secret (the Import .env
 * rules), and any string that is itself a credential is replaced. Agents
 * sometimes send what they shouldn't; the log must not keep it.
 */
function redact(v: unknown, key = "", depth = 0): unknown {
  if (depth > 6) return "[…]";
  // "key" and "keys" hold variable names, never values
  if (key && !/^keys?$/i.test(key) && (REDACTED_FIELDS.test(key) || looksSecret(key))) return v === undefined || v === null || v === "" ? v : "[redacted]";
  if (typeof v === "string") return secretValue(v) ? "[redacted]" : v;
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => redact(x, "", depth + 1));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redact(x, k, depth + 1)]));
  }
  return v;
}

export function auditArgs(tool: string, args: Record<string, unknown>): string {
  const copy = redact(args) as Record<string, unknown>;
  if (tool === "set_app_env" && Array.isArray(args.set)) {
    copy.set = (args.set as Record<string, unknown>[]).map((v) => ({ key: v.key, ...(v.kind ? { kind: v.kind } : {}), ...(v.secret !== undefined ? { secret: v.secret } : {}), value: "[redacted]" }));
  }
  return JSON.stringify(copy).slice(0, 2000);
}
