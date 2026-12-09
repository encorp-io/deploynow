/**
 * Shallow checkout of one commit or branch into a build directory.
 * The GitHub token travels in git's environment (GIT_CONFIG_*), never on the
 * command line or in the remote URL, so it can't show up in ps or logs.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { runCommand } from "../docker/cliBridge";

export const BRANCH_RE = /^(?!-)(?!.*\.\.)[\w./-]{1,200}$/;
export const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** https only; no credentials, ports are fine. */
export function validateRepoUrl(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim() : "";
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new Error("Enter the repository's https URL, e.g. https://github.com/org/app");
  }
  if (url.protocol !== "https:") throw new Error("Only https repository URLs are supported");
  if (url.username || url.password) throw new Error("Don't put credentials in the URL; set a GitHub token in Settings");
  if (!/^[\w.-]+$/.test(url.hostname)) throw new Error("Invalid repository host");
  if (!/^\/[\w.\/-]+$/.test(url.pathname) || url.pathname.includes("..")) throw new Error("Invalid repository path");
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/$/, "");
}

/** Relative path inside the repository, no escaping it. */
export function validateRepoPath(raw: unknown, fallback: string): string {
  const v = (typeof raw === "string" ? raw.trim() : "") || fallback;
  const clean = v.replace(/^\.\/+/, "").replace(/\/+$/, "") || ".";
  if (clean.startsWith("/") || clean.split("/").includes("..") || !/^[\w./ -]+$/.test(clean)) {
    throw new Error(`Invalid path "${v}": use a path inside the repository`);
  }
  return clean;
}

/**
 * Hosts the Settings GitHub token may be sent to. Anything else (a GitLab URL, a
 * typo, a hostile host) is fetched anonymously, so the token can't leak to it.
 * GITHUB_HOSTS adds GitHub Enterprise hosts, comma separated.
 */
export function tokenAllowedFor(repoUrl: string): boolean {
  let host = "";
  try {
    host = new URL(repoUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  const extra = (process.env.GITHUB_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return host === "github.com" || extra.includes(host);
}

/** host[:port] of a repository URL, lower case; "" if it isn't one. */
export function repoHost(repoUrl: string): string {
  try {
    return new URL(repoUrl).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * May this credential go to the repository's host? A Git account goes only to
 * its own host; a bare token (the Settings GitHub token) only to GitHub hosts.
 */
export function credentialAllowedFor(repoUrl: string, cred: string | GitToken): boolean {
  if (typeof cred === "string" || !cred.host) return tokenAllowedFor(repoUrl);
  return !!repoHost(repoUrl) && repoHost(repoUrl) === cred.host.toLowerCase();
}

export function gitEnv(repoUrl: string, cred?: string | GitToken): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: "/tmp",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/false",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
  };
  const token = typeof cred === "string" ? cred : cred?.token;
  if (cred && token && credentialAllowedFor(repoUrl, cred)) {
    const user = (typeof cred === "string" ? "" : cred.username) || "x-access-token";
    const host = new URL(repoUrl).origin;
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = `http.${host}/.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  }
  return env;
}

/**
 * A credential DeployNow may send to a Git host, with a name for the log (never
 * the value). `host` set: a Git account, sent only to that host. Unset: a
 * GitHub token, sent only to GitHub hosts.
 */
export interface GitToken {
  label: string;
  token: string;
  username?: string;
  host?: string;
}

/** The credentials to try for this repository: each only for its hosts, each value once. */
export function usableTokens(repoUrl: string, tokens: string | GitToken[] | undefined): GitToken[] {
  if (!tokens) return [];
  const list = typeof tokens === "string" ? [{ label: "the Settings GitHub token", token: tokens }] : tokens;
  const seen = new Set<string>();
  return list.filter((t) => {
    if (!t.token || seen.has(t.token) || !credentialAllowedFor(repoUrl, t)) return false;
    seen.add(t.token);
    return true;
  });
}

export type GitFailure = "denied" | "unauthenticated" | "not-found";

/** Fetch attempts: each token, then once without one; just anonymous when there are none. */
export function fetchAttempts(tokens: GitToken[]): (GitToken | null)[] {
  return [...tokens, null];
}

/** What git's output says went wrong, when it was about access. */
export function gitAccessFailure(lines: string[]): GitFailure | null {
  const text = lines.join("\n");
  if (/Write access to repository not granted|returned error: 403|Permission to .* denied/i.test(text)) return "denied";
  if (/could not read Username|terminal prompts disabled|Authentication failed|returned error: 401|Invalid username or (password|token)/i.test(text)) return "unauthenticated";
  if (/Repository not found|returned error: 404/i.test(text)) return "not-found";
  return null;
}

function ownerRepo(repoUrl: string): { owner: string; repo: string } {
  try {
    const parts = new URL(repoUrl).pathname.replace(/\.git$/, "").split("/").filter(Boolean);
    return { owner: parts[0] ?? "", repo: parts.slice(0, 2).join("/") };
  } catch {
    return { owner: "", repo: repoUrl };
  }
}

function joinLabels(labels: string[]): string {
  return labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/**
 * A plain explanation of an access failure. GitHub answers "Write access to
 * repository not granted" (403) to a fetch when the token can't read the
 * repository, which sends people looking for a write permission they don't need.
 */
export function explainGitAccess(failure: GitFailure, repoUrl: string, tried: string[], notes: string[] = []): string {
  const { owner, repo } = ownerRepo(repoUrl);
  const host = repoHost(repoUrl);
  const github = tokenAllowedFor(repoUrl);
  const where = `Settings → Git accounts (or one for this project, or your own under Account, picked on the app)`;
  if (!tried.length) {
    return `${repo} is private or doesn't exist, and there's no Git account for ${host}. Add one that can read it in ${where}.`;
  }
  const who = joinLabels(tried);
  if (!github) {
    if (failure === "unauthenticated") return `${host} didn't accept ${who} for ${repo} (401): the token or user name is wrong, expired or revoked.`;
    return `${host} refused ${who} for ${repo}: check that the token can read this repository (read access is enough), and the URL.`;
  }
  const fix =
    `A fine-grained token needs Resource owner ${owner || "the repository's owner"}, this repository selected (or All repositories), ` +
    `Repository permissions → Contents: Read-only, and, if ${owner || "the organization"} requires approval for fine-grained tokens, an owner's approval ` +
    `(Organization settings → Personal access tokens → Pending requests). A classic token needs the repo scope (read:packages alone isn't enough), and Configure SSO → Authorize if the organization uses SAML SSO. ` +
    `Read access is enough; DeployNow never pushes. Check access to the repository on the app's Settings tab.`;
  // What GitHub's API said about each token is more precise than the general advice
  const advice = notes.length ? notes.join(" ") : fix;
  if (failure === "denied") {
    return `GitHub refused ${who} for ${repo} (403 "Write access to repository not granted", which GitHub also says when a token can't read the repository). ${advice}`;
  }
  if (failure === "unauthenticated") {
    return `GitHub didn't accept ${who} for ${repo} (401): the token is wrong, expired or revoked. Set a new one in ${where}.`;
  }
  return `GitHub says ${repo} doesn't exist for ${who}: check the URL, or the token can't see this private repository. ${advice}`;
}

/** Asks the host why a credential can't read a repository (GitHub's API); "" if it can't tell. */
export type Diagnose = (repoUrl: string, cred: GitToken) => Promise<string>;

async function accessError(failure: GitFailure, repoUrl: string, tried: GitToken[], diagnose?: Diagnose): Promise<Error> {
  const notes = diagnose ? (await Promise.all(tried.slice(0, 3).map((t) => diagnose(repoUrl, t).catch(() => "")))).filter(Boolean) : [];
  return new Error(explainGitAccess(failure, repoUrl, tried.map((t) => t.label), notes));
}

/**
 * git ls-remote with each credential in turn, then without one. Returns the
 * output of the attempt that worked; throws a plain explanation when the host
 * refused them all.
 */
export async function lsRemote(
  repoUrl: string,
  query: { flags: string[]; refs: string[] },
  tokens: string | GitToken[] | undefined,
  opts: { diagnose?: Diagnose; timeoutMs?: number; anonymous?: boolean } = {},
): Promise<string[]> {
  const usable = usableTokens(repoUrl, tokens || undefined);
  // anonymous: false tests the credentials alone (a public repository would hide a bad token)
  const attempts = opts.anonymous === false ? (usable.length ? usable : []) : fetchAttempts(usable);
  if (!attempts.length) throw new Error("That account can't be used for this repository's host");
  const tried: GitToken[] = [];
  let tokenFailure: GitFailure | null = null;
  for (let i = 0; i < attempts.length; i++) {
    const t = attempts[i];
    const lines: string[] = [];
    const failed = await runCommand("git", ["ls-remote", ...query.flags, "--", repoUrl, ...query.refs], {
      cwd: os.tmpdir(),
      env: gitEnv(repoUrl, t ?? undefined),
      onOutput: (l) => lines.push(l),
      timeoutMs: opts.timeoutMs ?? 60_000,
    }).then(
      () => null,
      (err: Error) => err,
    );
    if (!failed) return lines;
    if (t) tried.push(t);
    const failure = gitAccessFailure(lines);
    if (t && failure) tokenFailure = failure;
    if (failure && i < attempts.length - 1) continue;
    if (failure) throw await accessError(tokenFailure ?? failure, repoUrl, tried, opts.diagnose);
    throw new Error(lines.filter((l) => !/^[0-9a-f]{40}\s/.test(l)).slice(-1)[0] || failed.message);
  }
  return [];
}

export interface CheckoutResult {
  sha: string;
  message: string;
}

export async function checkout(
  dir: string,
  repoUrl: string,
  ref: { branch: string; sha?: string },
  opts: { token?: string; tokens?: GitToken[]; log: (line: string) => void; signal?: AbortSignal; diagnose?: Diagnose },
): Promise<CheckoutResult> {
  if (!BRANCH_RE.test(ref.branch)) throw new Error("Invalid branch name");
  if (ref.sha && !SHA_RE.test(ref.sha)) throw new Error("Invalid commit");
  const tokens = usableTokens(repoUrl, opts.tokens ?? opts.token);
  let env = gitEnv(repoUrl);
  const run = (args: string[], onOutput = opts.log) =>
    runCommand("git", args, { cwd: dir, env, onOutput, signal: opts.signal, timeoutMs: 5 * 60_000 });

  await run(["init", "--quiet"]);
  await run(["remote", "add", "origin", repoUrl]);
  const target = ref.sha ?? `refs/heads/${ref.branch}`;
  // Each credential in turn (the app's Git account, the project's and shared ones,
  // the Settings GitHub token), then without one, so a stale token can't break a
  // public repository. The next attempt runs only when the host refused the last.
  const attempts = fetchAttempts(tokens);
  const tried: GitToken[] = [];
  let tokenFailure: { failure: GitFailure; lines: string[] } | null = null;
  for (let i = 0; i < attempts.length; i++) {
    const t = attempts[i];
    env = gitEnv(repoUrl, t ?? undefined);
    const lines: string[] = [];
    try {
      await run(["fetch", "--depth", "1", "--no-tags", "--quiet", "origin", target], (l) => lines.push(l));
      for (const l of lines) opts.log(l);
      if (i > 0) opts.log(`Fetched ${t ? `with ${t.label}` : "without a token"}`);
      break;
    } catch (err) {
      const failure = gitAccessFailure(lines);
      if (t) tried.push(t);
      if (t && failure) tokenFailure = { failure, lines };
      if (failure && i < attempts.length - 1) {
        const next = attempts[i + 1];
        opts.log(`${repoHost(repoUrl)} refused ${t?.label ?? "the request"}; trying ${next ? next.label : "without a token"}`);
        continue;
      }
      // Report what GitHub said to the tokens, not to the anonymous retry
      const report = failure && tokenFailure ? tokenFailure : { failure, lines };
      for (const l of report.lines) opts.log(l);
      if (report.failure) throw await accessError(report.failure, repoUrl, tried, opts.diagnose);
      throw err;
    }
  }
  await run(["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"]);
  if (await hasSubmodules(dir)) {
    await run(["submodule", "update", "--init", "--recursive", "--depth", "1"]);
  }
  assertNoEscapingLinks(dir);

  let sha = "";
  let message = "";
  await runCommand("git", ["log", "-1", "--format=%H%n%s"], {
    cwd: dir,
    env,
    onOutput: (l) => (sha ? (message ||= l) : (sha = l.trim())),
  });
  return { sha, message: message.slice(0, 300) };
}

/**
 * Refuse a checkout with symlinks that lead out of the repository. Compose and the
 * docker CLI run inside the DeployNow container and follow links, so a committed
 * `docker-compose.yml -> /proc/1/environ` or `env_file: ./x` with `x -> /data/…`
 * would read DeployNow's own secrets.
 */
export function assertNoEscapingLinks(root: string, maxEntries = 200_000): void {
  const realRoot = fs.realpathSync(root);
  const inside = (p: string) => p === realRoot || p.startsWith(realRoot + path.sep);
  const stack = [realRoot];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++seen > maxEntries) throw new Error(`The repository has more than ${maxEntries} files`);
      const full = path.join(dir, entry.name);
      if (dir === realRoot && entry.name === ".git") continue;
      if (entry.isSymbolicLink()) {
        const target = path.resolve(dir, fs.readlinkSync(full));
        let real = target;
        try {
          real = fs.realpathSync(full);
        } catch {
          // dangling: judge the link by where it points
        }
        if (!inside(target) || !inside(real)) {
          throw new Error(`${path.relative(realRoot, full)} is a link to outside the repository; DeployNow won't deploy it`);
        }
      } else if (entry.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

async function hasSubmodules(dir: string): Promise<boolean> {
  return fs.existsSync(path.join(dir, ".gitmodules"));
}
