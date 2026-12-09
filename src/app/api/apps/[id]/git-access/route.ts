import { NextResponse } from "next/server";
import { appGate } from "@/lib/apps/access";
import { readJson } from "@/lib/apiAuth";
import { prisma } from "@/lib/prisma";
import { appGitContext, canUseGitAccount, diagnoseGithubAccess, gitCredentials } from "@/lib/gitAccounts";
import { remoteBranchHead } from "@/lib/apps/autoUpdate";

type Params = { params: Promise<{ id: string }> };

/**
 * POST { gitAccountId? }: can DeployNow read this app's repository and branch?
 * Tries the credentials a deploy would (or the account given, before it is
 * saved) and says which one worked, or why GitHub refused them. Deploys nothing.
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const gate = await appGate(id, "app.manage");
  if (!gate.ok) return gate.response;
  const { app, user } = gate;
  if (app.sourceType !== "git-dockerfile" && app.sourceType !== "git-compose") {
    return NextResponse.json({ error: "This app doesn't deploy from a Git repository" }, { status: 400 });
  }
  const body = await readJson(request);
  const ctx = appGitContext(app);
  if (body.gitAccountId !== undefined) {
    const pick = body.gitAccountId ? String(body.gitAccountId) : null;
    if (pick && pick !== app.gitAccountId) {
      const a = await prisma.gitAccount.findUnique({ where: { id: pick } });
      if (!a || !canUseGitAccount(user, a, app.environment.projectId)) return NextResponse.json({ error: "That Git account doesn't exist, or this app can't use it" }, { status: 400 });
    }
    ctx.gitAccountId = pick;
  }
  const tokens = await gitCredentials(app.gitRepo, ctx);
  const branch = app.gitBranch || "main";
  try {
    const sha = await remoteBranchHead(app.gitRepo, branch, tokens, { diagnose: diagnoseGithubAccess });
    return NextResponse.json({ ok: true, message: `Can read ${branch} (${sha.slice(0, 12)})`, tried: tokens.map((t) => t.label) });
  } catch (err) {
    return NextResponse.json({ ok: false, message: (err as Error).message, tried: tokens.map((t) => t.label) });
  }
}
