import { NextResponse } from "next/server";
import { readJson, requireUser } from "@/lib/apiAuth";
import { audit, clientIp } from "@/lib/audit";
import { OAuthError } from "@/lib/oauth/clients";
import { issuerUrl, mcpEnabled, mcpResourceUrl, scopeForRole } from "@/lib/oauth/config";
import { approve, checkAuthorizeRequest, errorRedirect, errorsMayRedirect, validProjectIds } from "@/lib/oauth/server";
import { prisma } from "@/lib/prisma";
import { visibleProjectFilter } from "@/lib/apps/access";

/**
 * The consent screen's answer. Body: { query: the /oauth/authorize query string,
 * decision: "allow" | "deny", role: "viewer" | "operator" | "admin", projectIds?: [] }.
 * projectIds limits the connection to those projects; empty or left out = all.
 * Returns { redirect } for the browser to follow back to the app.
 */
export async function POST(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const { user } = gate;
  if (user.tokenId) return NextResponse.json({ error: "Approve AI connections while signed in to DeployNow" }, { status: 403 });
  if (!mcpEnabled()) return NextResponse.json({ error: "AI connectors are turned off on this server" }, { status: 403 });

  const body = await readJson(request);
  const ctx = { issuer: issuerUrl(request), mcpResource: mcpResourceUrl(request) };
  const check = await checkAuthorizeRequest(new URLSearchParams(String(body.query ?? "")), ctx);
  if (!check.ok) {
    if ("fatal" in check) return NextResponse.json({ error: check.fatal }, { status: 400 });
    if (!(await errorsMayRedirect(user.id, check.clientId))) return NextResponse.json({ error: check.description }, { status: 400 });
    return NextResponse.json({ redirect: check.redirect });
  }
  const { req } = check;
  const actor = { id: user.id, email: user.email };
  const ip = clientIp(request);

  if (body.decision !== "allow") {
    await audit({ actor, ip, action: "oauth.deny", targetType: "oauth_client", targetId: req.client.id, message: `${user.email} declined AI access for ${req.client.name}` });
    return NextResponse.json({ redirect: errorRedirect(req.redirectUri, "access_denied", "The person declined access", req.state, ctx.issuer) });
  }
  try {
    const projectIds = await validProjectIds(body.projectIds);
    if (projectIds.length) {
      const visible = await prisma.project.count({ where: { AND: [visibleProjectFilter(user), { id: { in: projectIds } }] } });
      if (visible !== projectIds.length) return NextResponse.json({ error: "Unknown project" }, { status: 400 });
    }
    const { grant, redirect } = await approve(user, req, String(body.role ?? ""), ctx, projectIds);
    await audit({
      actor,
      ip,
      action: "oauth.authorize",
      targetType: "oauth_grant",
      targetId: grant.id,
      message: `${user.email} connected ${req.client.name} with ${scopeForRole(grant.role).split(" ").pop()} access`,
      details: `redirect ${new URL(req.redirectUri).origin}${projectIds.length ? `; limited to ${projectIds.length} project${projectIds.length === 1 ? "" : "s"}` : ""}`,
    });
    return NextResponse.json({ redirect });
  } catch (err) {
    if (err instanceof OAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
