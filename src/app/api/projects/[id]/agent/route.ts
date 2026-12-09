import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { projectGate } from "@/lib/apps/access";
import { parseJson, type SecretKey } from "@/lib/agent/requests";

/**
 * "What the agent did" in a project: every MCP tool call that touched it (tool,
 * input without values, result, connection) and what agents asked people for.
 * Operators of the project see it, like the audit log.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await projectGate(id, "app.deploy");
  if (!gate.ok) return gate.response;
  const limit = Math.min(500, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 200));
  const [events, requests] = await Promise.all([
    prisma.auditEvent.findMany({
      where: { projectId: id, OR: [{ action: { startsWith: "mcp." } }, { action: { startsWith: "agent." } }] },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
    prisma.agentRequest.findMany({ where: { projectId: id }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const now = Date.now();
  return NextResponse.json({
    project: { id: gate.project.id, name: gate.project.name },
    events: events.map((e) => ({
      id: e.id,
      at: e.createdAt,
      action: e.action,
      tool: e.action === "mcp.tool_call" ? e.targetId : "",
      actorEmail: e.actorEmail,
      via: e.via,
      outcome: e.outcome,
      message: e.message,
      details: e.details,
    })),
    requests: requests.map((r) => {
      const payload = parseJson<Record<string, unknown>>(r.payload, {});
      const status = r.status === "pending" && r.expiresAt.getTime() < now ? "expired" : r.status;
      return {
        id: r.id,
        kind: r.kind,
        action: r.action,
        status,
        connectionName: r.connectionName,
        what:
          r.kind === "env_secrets"
            ? `Secrets: ${((payload.keys as SecretKey[]) ?? []).map((k) => k.key).join(", ")}`
            : r.kind === "registry_login"
              ? `Registry login for ${String(payload.registry ?? "")}`
              : String(payload.summary ?? r.action),
        createdAt: r.createdAt,
        completedByEmail: r.completedByEmail,
      };
    }),
  });
}
