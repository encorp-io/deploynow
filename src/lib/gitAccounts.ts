/**
 * Git accounts: the credentials DeployNow fetches private repositories with.
 *
 * They're kept apart from registry logins on purpose. A GHCR token usually has
 * read:packages and nothing else, so it can pull images but not read code, and
 * a repository token often can't pull images. Mixing them gave deploys that
 * failed with GitHub's misleading "Write access to repository not granted".
 *
 * Same ownership model as registry logins:
 *  - shared accounts belong to DeployNow (admins add them; project admins may
 *    add one limited to their project),
 *  - personal accounts belong to a person and are used only when picked on an
 *    app (gitAccountId), so an app never starts using someone's own token
 *    because of who clicked Deploy.
 *
 * For a fetch, DeployNow tries in order: the account picked on the app, the
 * project's shared accounts for the repository's host, the instance-wide ones,
 * the Settings GitHub token (github.com and GITHUB_HOSTS only), then no token.
 * A token goes only to its own account's host.
 */
import type { GitAccount } from "@prisma/client";
import { prisma } from "./prisma";
import { decryptSecret, encryptSecret } from "./secretsCrypto";
import { canManageRegistry, canUseRegistry, MASK, OWNER_TYPES, type Actor, type OwnerType } from "./registryAuth";
import { lsRemote, repoHost, tokenAllowedFor, type GitToken } from "./deploy/git";

export class GitAccountError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i;

/** "https://github.com/" → "github.com"; keeps a port. */
export function normalizeGitHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "");
}

export type GitProvider = "github" | "gitlab" | "bitbucket" | "other";

export function gitProvider(host: string): GitProvider {
  if (host === "github.com" || isGithubHost(host)) return "github";
  if (host === "gitlab.com") return "gitlab";
  if (host === "bitbucket.org") return "bitbucket";
  return "other";
}

/** github.com, or a GitHub Enterprise host listed in GITHUB_HOSTS. */
export function isGithubHost(host: string): boolean {
  return tokenAllowedFor(`https://${host}/`);
}

/** The user name a host expects with an access token, when none is given. */
function defaultUsername(host: string): string {
  const p = gitProvider(host);
  if (p === "gitlab") return "oauth2";
  if (p === "bitbucket") return "x-token-auth";
  return "x-access-token";
}

// ─── Permissions (the registry-login rules) ──────────────────────────────────

export const canManageGitAccount = (actor: Actor, a: Pick<GitAccount, "ownerType" | "userId" | "projectId">) => canManageRegistry(actor, a);
export const canUseGitAccount = (actor: Actor, a: Pick<GitAccount, "ownerType" | "userId" | "projectId">, projectId: string) => canUseRegistry(actor, a, projectId);

/** Accounts `actor` can see: their own, and every shared one (tokens stay masked). */
export async function visibleGitAccounts(actor: Actor, filter: { projectId?: string } = {}) {
  const rows = await prisma.gitAccount.findMany({
    where: { OR: [{ ownerType: "shared" }, { ownerType: "personal", userId: actor.id }] },
    include: { project: { select: { id: true, name: true } } },
    orderBy: [{ ownerType: "asc" }, { name: "asc" }],
  });
  return filter.projectId ? rows.filter((a) => canUseGitAccount(actor, a, filter.projectId!)) : rows;
}

// ─── Validation and serialisation ─────────────────────────────────────────────

export interface GitAccountInput {
  name: string;
  host: string;
  username: string;
  token?: string;
  ownerType: OwnerType;
  userId: string | null;
  projectId: string | null;
}

/** Check a create (no `existing`) or update body. Owner and project are fixed once created. */
export async function validateGitAccount(raw: Record<string, unknown>, actor: Actor, existing?: GitAccount): Promise<GitAccountInput> {
  const name = String(raw.name ?? existing?.name ?? "").trim();
  if (!name || name.length > 80) throw new GitAccountError("Give the account a name");
  const host = normalizeGitHost(String(raw.host ?? existing?.host ?? "github.com"));
  if (!HOST_RE.test(host)) throw new GitAccountError("Enter the Git host, e.g. github.com, gitlab.com or git.example.com");
  const username = String(raw.username ?? existing?.username ?? "").trim() || defaultUsername(host);
  if (username.length > 200 || /[:\s]/.test(username)) throw new GitAccountError("Invalid user name");
  const token = typeof raw.token === "string" && raw.token !== MASK && raw.token.trim() !== "" ? raw.token.trim() : null;
  if (!token && !existing) throw new GitAccountError("Enter the access token");
  if (token && (token.length > 4000 || /\s/.test(token))) throw new GitAccountError("That doesn't look like an access token");

  let ownerType: OwnerType;
  let userId: string | null;
  let projectId: string | null;
  if (existing) {
    if (raw.ownerType !== undefined && raw.ownerType !== existing.ownerType) throw new GitAccountError("An account can't move between personal and shared; add a new one");
    if (raw.projectId !== undefined && (raw.projectId || null) !== existing.projectId) throw new GitAccountError("A shared account can't move to another project; add a new one");
    // The token was entered for that host: a new host needs it entered again, so it can't be redirected
    if (host !== existing.host && !token) throw new GitAccountError("Enter the token again when you change the host");
    ownerType = existing.ownerType as OwnerType;
    userId = existing.userId;
    projectId = existing.projectId;
  } else {
    const t = raw.ownerType ?? "shared";
    if (!OWNER_TYPES.includes(t as OwnerType)) throw new GitAccountError("ownerType is shared or personal");
    ownerType = t as OwnerType;
    userId = ownerType === "personal" ? actor.id : null;
    projectId = ownerType === "shared" && raw.projectId ? String(raw.projectId) : null;
    if (ownerType === "personal" && raw.projectId) throw new GitAccountError("Personal accounts aren't tied to a project");
    if (projectId && !(await prisma.project.findUnique({ where: { id: projectId } }))) throw new GitAccountError("That project doesn't exist");
  }

  const clash = await prisma.gitAccount.findFirst({ where: { name, ownerType, userId, projectId, ...(existing ? { id: { not: existing.id } } : {}) } });
  if (clash) throw new GitAccountError(ownerType === "personal" ? "You already have an account with that name" : "A shared account with that name already exists", 409);

  return { name, host, username, ...(token ? { token: encryptSecret(token) } : {}), ownerType, userId, projectId };
}

type WithProject = GitAccount & { project?: { id: string; name: string } | null };

export function serializeGitAccount(a: WithProject, actor?: Actor) {
  return {
    id: a.id,
    name: a.name,
    host: a.host,
    provider: gitProvider(a.host),
    username: a.username,
    token: a.token ? MASK : "",
    ownerType: a.ownerType,
    mine: a.ownerType === "personal" && !!actor && a.userId === actor.id,
    projectId: a.projectId,
    projectName: a.project?.name ?? null,
    canManage: actor ? canManageGitAccount(actor, a) : false,
    lastTestAt: a.lastTestAt,
    lastTestOk: a.lastTestOk,
    lastTestMessage: a.lastTestMessage,
    createdBy: a.createdBy,
    createdAt: a.createdAt,
  };
}

// ─── Resolution ───────────────────────────────────────────────────────────────

export interface GitContext {
  projectId?: string | null;
  /** The account picked on the app */
  gitAccountId?: string | null;
}

export function appGitContext(app: { gitAccountId?: string | null; environment?: { projectId: string } | null }): GitContext {
  return { projectId: app.environment?.projectId ?? null, gitAccountId: app.gitAccountId ?? null };
}

function toToken(a: GitAccount): GitToken | null {
  const token = decryptSecret(a.token);
  return token ? { label: `the Git account "${a.name}"`, token, username: a.username, host: a.host } : null;
}

/** The picked account, if it still exists and may still be used for this project. */
async function picked(ctx: GitContext): Promise<GitAccount | null> {
  if (!ctx.gitAccountId) return null;
  const a = await prisma.gitAccount.findUnique({ where: { id: ctx.gitAccountId }, include: { user: { select: { disabledAt: true } } } });
  if (!a) return null;
  if (a.ownerType === "personal" && (!a.user || a.user.disabledAt)) return null;
  if (a.ownerType === "shared" && a.projectId && a.projectId !== ctx.projectId) return null;
  return a;
}

/**
 * Credentials to fetch `repoUrl` with, in the order to try them. Each goes only
 * to its own host (checked again in gitEnv); labels name them for the log.
 */
export async function gitCredentials(repoUrl: string, ctx: GitContext = {}): Promise<GitToken[]> {
  const host = repoHost(repoUrl);
  const out: GitToken[] = [];
  const add = (t: GitToken | null) => {
    if (t && !out.some((o) => o.token === t.token)) out.push(t);
  };
  const chosen = await picked(ctx);
  if (chosen && chosen.host === host) add(toToken(chosen));
  if (host) {
    const shared = await prisma.gitAccount.findMany({
      where: { ownerType: "shared", host, OR: [{ projectId: null }, ...(ctx.projectId ? [{ projectId: ctx.projectId }] : [])] },
      orderBy: { createdAt: "asc" },
    });
    for (const a of [...shared.filter((a) => a.projectId), ...shared.filter((a) => !a.projectId)]) add(toToken(a));
  }
  if (tokenAllowedFor(repoUrl)) {
    const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
    const token = settings?.githubToken ? decryptSecret(settings.githubToken) : "";
    if (token) add({ label: "the Settings GitHub token", token });
  }
  return out;
}

// ─── Diagnosis ────────────────────────────────────────────────────────────────

function apiBase(host: string): string {
  return host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
}

function ownerRepo(repoUrl: string): string {
  try {
    return new URL(repoUrl).pathname.replace(/\.git$/, "").split("/").filter(Boolean).slice(0, 2).join("/");
  } catch {
    return "";
  }
}

/** What kind of GitHub token this is, from its prefix (the value itself is never shown). */
export function githubTokenKind(token: string): string {
  if (token.startsWith("github_pat_")) return "fine-grained token";
  if (token.startsWith("ghp_")) return "classic token";
  if (token.startsWith("gho_")) return "OAuth token";
  if (token.startsWith("ghs_")) return "GitHub App token";
  return "token";
}

type Fetch = typeof fetch;

/**
 * Ask GitHub's API why a token can't read a repository. Git only says 403
 * "Write access to repository not granted"; the API names the missing scope,
 * the SAML SSO or token policy of the organization, or that the repository
 * isn't visible to the token. Returns "" when it can't tell (not GitHub, network).
 */
export async function diagnoseGithubAccess(repoUrl: string, cred: GitToken, doFetch: Fetch = fetch): Promise<string> {
  const host = repoHost(repoUrl);
  const repo = ownerRepo(repoUrl);
  if (!host || !repo.includes("/") || !isGithubHost(host) || !/^https:/i.test(repoUrl)) return "";
  const kind = githubTokenKind(cred.token);
  const headers = { Authorization: `Bearer ${cred.token}`, Accept: "application/vnd.github+json", "User-Agent": "deploynow", "X-GitHub-Api-Version": "2022-11-28" };
  try {
    const res = await doFetch(`${apiBase(host)}/repos/${repo}`, { headers, redirect: "manual", signal: AbortSignal.timeout(8000) });
    const scopes = res.headers.get("x-oauth-scopes");
    const scopeText = scopes !== null && kind !== "fine-grained token" ? ` (scopes: ${scopes.trim() || "none"})` : "";
    const sso = res.headers.get("x-github-sso");
    const body = (await res.json().catch(() => ({}))) as { message?: string; private?: boolean; permissions?: { pull?: boolean } };
    const label = `${cred.label} is a ${kind}${scopeText}`;
    if (res.ok) {
      return body.permissions?.pull === false
        ? `${label} and can see ${repo}, but can't read its code.`
        : `${label} and can read ${repo} through the API${kind === "fine-grained token" ? ", but not its code: give it Repository permissions → Contents: Read-only" : ""}.`;
    }
    if (res.status === 401) return `${label}: GitHub says it's invalid, expired or revoked.`;
    if (sso) return `${label}: ${repo.split("/")[0]} uses SAML SSO and the token isn't authorized for it. On GitHub, open the token and choose Configure SSO → Authorize.`;
    if (res.status === 403) return `${label}: GitHub says "${(body.message ?? "forbidden").slice(0, 300)}".`;
    if (res.status === 404) {
      if (kind === "classic token" && scopes !== null && !/(^|,\s*)repo(,|$)/.test(scopes)) {
        return `${label}: it lacks the repo scope, which a classic token needs to read a private repository. read:packages only covers images.`;
      }
      if (kind === "fine-grained token") {
        return `${label} and can't see ${repo}: set Resource owner to ${repo.split("/")[0]}, select this repository (or All repositories), give Contents: Read-only, and get the organization's approval if it asks for one.`;
      }
      return `${label} and can't see ${repo}: the account behind it has no access to the repository, or the URL is wrong.`;
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * Test an account: can it read `repoUrl` (any host, with git ls-remote), and
 * for GitHub, who is it and why not. Without a repository, GitHub accounts
 * check the token itself; other hosts need a repository.
 */
export async function testGitAccount(
  a: GitAccount,
  repoUrl: string | undefined,
  deps: { lsRemote?: typeof lsRemote; fetch?: Fetch } = {},
): Promise<{ ok: boolean; message: string }> {
  const cred = toToken(a);
  if (!cred) return { ok: false, message: "The token can't be read; enter it again" };
  if (repoUrl) {
    if (repoHost(repoUrl) !== a.host) return { ok: false, message: `${repoUrl} isn't on ${a.host}` };
    try {
      // Reading HEAD proves read access without listing every branch; no anonymous retry here
      await (deps.lsRemote ?? lsRemote)(repoUrl, { flags: [], refs: ["HEAD"] }, [cred], { anonymous: false });
      return { ok: true, message: `Can read ${ownerRepo(repoUrl) || repoUrl}` };
    } catch (err) {
      const why = (await diagnoseGithubAccess(repoUrl, cred, deps.fetch)) || (err as Error).message;
      return { ok: false, message: why };
    }
  }
  if (!isGithubHost(a.host)) return { ok: false, message: "Give a repository to test with" };
  try {
    const res = await (deps.fetch ?? fetch)(`${apiBase(a.host)}/user`, {
      headers: { Authorization: `Bearer ${cred.token}`, Accept: "application/vnd.github+json", "User-Agent": "deploynow" },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401) return { ok: false, message: "GitHub says the token is invalid, expired or revoked" };
    if (!res.ok) return { ok: false, message: `GitHub answered ${res.status}` };
    const user = (await res.json().catch(() => ({}))) as { login?: string };
    const kind = githubTokenKind(cred.token);
    const scopes = res.headers.get("x-oauth-scopes");
    const scopeText = scopes !== null && kind !== "fine-grained token" ? `, scopes: ${scopes.trim() || "none"}` : "";
    const warn = kind === "classic token" && scopes !== null && !/(^|,\s*)repo(,|$)/.test(scopes) ? ". Without the repo scope it can only read public repositories" : "";
    return { ok: true, message: `Signed in as ${user.login ?? "?"} (${kind}${scopeText})${warn}. Test with a repository to check access to it.` };
  } catch {
    return { ok: false, message: "Couldn't reach GitHub" };
  }
}
