import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readJson, requireUser } from "@/lib/apiAuth";
import { audit, clientIp } from "@/lib/audit";
import { canManageGitAccount, GitAccountError, serializeGitAccount, validateGitAccount, visibleGitAccounts } from "@/lib/gitAccounts";

/**
 * GET lists your personal Git accounts and every shared one (tokens masked).
 * ?projectId= narrows it to the accounts an app in that project may use.
 */
export async function GET(request?: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const projectId = request ? new URL(request.url).searchParams.get("projectId") ?? undefined : undefined;
  const rows = await visibleGitAccounts(gate.user, { projectId });
  return NextResponse.json(rows.map((a) => serializeGitAccount(a, gate.user)));
}

/** POST adds an account: { ownerType: "personal" | "shared", projectId?, name, host, username?, token } */
export async function POST(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  try {
    const v = await validateGitAccount(await readJson(request), gate.user);
    if (!canManageGitAccount(gate.user, v)) {
      return NextResponse.json({ error: v.projectId ? "Only admins of this project can add its shared Git accounts" : "Only admins can add shared Git accounts" }, { status: 403 });
    }
    const a = await prisma.gitAccount.create({ data: { ...v, token: v.token!, createdBy: gate.user.email }, include: { project: { select: { id: true, name: true } } } });
    const kind = a.ownerType === "personal" ? "personal Git account" : a.projectId ? `shared Git account for project ${a.project?.name}` : "shared Git account";
    await audit({ actor: { id: gate.user.id, email: gate.user.email }, ip: clientIp(request), action: "git_account.create", targetType: "git_account", targetId: a.id, projectId: a.projectId ?? undefined, message: `${gate.user.email} added ${kind} ${a.name} (${a.host})` });
    return NextResponse.json(serializeGitAccount(a, gate.user), { status: 201 });
  } catch (err) {
    if (err instanceof GitAccountError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
