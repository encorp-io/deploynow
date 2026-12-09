import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readJson, requireUser, type CurrentUser } from "@/lib/apiAuth";
import { audit, clientIp } from "@/lib/audit";
import { can } from "@/lib/rbac";
import { validateRepoUrl } from "@/lib/deploy/git";
import { canManageGitAccount, GitAccountError, serializeGitAccount, testGitAccount, validateGitAccount } from "@/lib/gitAccounts";

type Params = { params: Promise<{ id: string }> };
const include = { project: { select: { id: true, name: true } } } as const;

/** The account, if `user` may manage it. Someone else's personal account is a 404, not a 403. */
async function load(id: string, user: CurrentUser) {
  const a = await prisma.gitAccount.findUnique({ where: { id }, include });
  if (!a || (a.ownerType === "personal" && a.userId !== user.id)) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (!canManageGitAccount(user, a)) return { error: NextResponse.json({ error: "You don't have permission to do that" }, { status: 403 }) };
  return { a };
}

export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const found = await load(id, gate.user);
  if (found.error) return found.error;
  try {
    const v = await validateGitAccount(await readJson(request), gate.user, found.a);
    const a = await prisma.gitAccount.update({ where: { id }, data: { ...v, ...(v.token ? { lastTestAt: null, lastTestOk: null, lastTestMessage: "" } : {}) }, include });
    await audit({ actor: { id: gate.user.id, email: gate.user.email }, ip: clientIp(request), action: "git_account.update", targetType: "git_account", targetId: id, projectId: a.projectId, message: `${gate.user.email} updated Git account ${a.name}${v.token ? " (new token)" : ""}` });
    return NextResponse.json(serializeGitAccount(a, gate.user));
  } catch (err) {
    if (err instanceof GitAccountError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}

/** POST { repo? } tests the account: who it is, and whether it can read `repo`. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const found = await load(id, gate.user);
  if (found.error) return found.error;
  const body = await readJson(request);
  let repo: string | undefined;
  if (typeof body.repo === "string" && body.repo.trim()) {
    try {
      repo = validateRepoUrl(body.repo);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  const result = await testGitAccount(found.a, repo);
  await prisma.gitAccount.update({ where: { id }, data: { lastTestAt: new Date(), lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 1000) } });
  return NextResponse.json(result);
}

/** DELETE removes it. Admins may also remove another user's personal account (offboarding). */
export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params;
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const a = await prisma.gitAccount.findUnique({ where: { id } });
  const allowed = a && (canManageGitAccount(gate.user, a) || (a.ownerType === "personal" && can(gate.user, "users.manage")));
  if (!a || !allowed) {
    if (a && a.ownerType === "shared") return NextResponse.json({ error: "You don't have permission to do that" }, { status: 403 });
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const using = await prisma.application.findMany({ where: { gitAccountId: id }, select: { name: true }, take: 5 });
  if (using.length) return NextResponse.json({ error: `Apps use this account (${using.map((x) => x.name).join(", ")}); change them first` }, { status: 409 });
  await prisma.gitAccount.delete({ where: { id } });
  await audit({ actor: { id: gate.user.id, email: gate.user.email }, ip: clientIp(request), action: "git_account.delete", targetType: "git_account", targetId: id, projectId: a.projectId, message: `${gate.user.email} removed Git account ${a.name}` });
  return NextResponse.json({ success: true });
}
