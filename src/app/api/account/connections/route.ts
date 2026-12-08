import { NextResponse } from "next/server";
import { requireUser } from "@/lib/apiAuth";
import { audit, clientIp } from "@/lib/audit";
import { mcpEnabled, mcpResourceUrl } from "@/lib/oauth/config";
import { listGrants, revokeGrant, setGrantProjects, validProjectIds } from "@/lib/oauth/server";
import { OAuthError } from "@/lib/oauth/clients";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/apiAuth";
import { visibleProjectFilter } from "@/lib/apps/access";

/** Your connected AI apps, and the MCP address to add DeployNow to one. */
export async function GET(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  if (gate.user.tokenId) return NextResponse.json({ error: "Not available with a token" }, { status: 403 });
  const projects = await prisma.project.findMany({ where: visibleProjectFilter(gate.user), select: { id: true, name: true }, orderBy: { name: "asc" } });
  return NextResponse.json({ enabled: mcpEnabled(), mcpUrl: mcpResourceUrl(request), connections: await listGrants(gate.user.id), projects });
}

/** PATCH ?id=<connection> { projectIds: [] }: limit a connection to some projects ([] = every project). */
export async function PATCH(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const { user } = gate;
  if (user.tokenId) return NextResponse.json({ error: "Not available with a token" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^c[a-z0-9]{24}$/.test(id)) return NextResponse.json({ error: "Invalid connection id" }, { status: 400 });
  let projectIds: string[];
  try {
    projectIds = await validProjectIds((await readJson(request)).projectIds);
  } catch (err) {
    if (err instanceof OAuthError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
  if (projectIds.length && (await prisma.project.count({ where: { AND: [visibleProjectFilter(user), { id: { in: projectIds } }] } })) !== projectIds.length) {
    return NextResponse.json({ error: "Unknown project" }, { status: 400 });
  }
  const g = await setGrantProjects(id, user.id, projectIds);
  if (!g) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
  await audit({
    actor: { id: user.id, email: user.email },
    ip: clientIp(request),
    action: "oauth.scope",
    targetType: "oauth_grant",
    targetId: id,
    message: projectIds.length ? `${user.email} limited ${g.client.name} to ${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : `${user.email} let ${g.client.name} reach every project`,
  });
  return NextResponse.json({ projectIds });
}

/** DELETE ?id=<connection>: the app's tokens stop working at once. */
export async function DELETE(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const { user } = gate;
  if (user.tokenId) return NextResponse.json({ error: "Not available with a token" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^c[a-z0-9]{24}$/.test(id)) return NextResponse.json({ error: "Invalid connection id" }, { status: 400 });
  const g = await revokeGrant(id, user.id);
  if (!g) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
  await audit({ actor: { id: user.id, email: user.email }, ip: clientIp(request), action: "oauth.revoke", targetType: "oauth_grant", targetId: id, message: `${user.email} disconnected ${g.client.name}` });
  return NextResponse.json({ revoked: true });
}
