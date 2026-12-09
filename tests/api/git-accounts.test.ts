/**
 * Git accounts (tokens for private repositories), against a real SQLite
 * database: who sees and manages which account, which credentials a fetch
 * tries and in what order, that a token only goes to its own host, and how an
 * app picks an account.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { execSync } from "child_process";
import fs from "fs";

const dir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const d = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "dn-api-git-"));
  process.env.DATABASE_URL = `file:${d}/api.db`;
  process.env.DEPLOYNOW_DATA_DIR = d;
  return d as string;
});

vi.mock("@/lib/apiAuth", () => import("../helpers/apiAuthMock"));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), clientIp: () => "1.2.3.4" }));
vi.mock("@/lib/endpoints", () => ({ dockerFor: vi.fn(async () => { throw new Error("no docker in tests"); }) }));
vi.mock("@/lib/deploy/runner", () => ({ teardownApplication: vi.fn(async () => {}), runDeployment: vi.fn() }));
vi.mock("@/lib/gitAccounts", async (orig) => ({
  ...(await orig<typeof import("@/lib/gitAccounts")>()),
  testGitAccount: vi.fn(async () => ({ ok: false, message: "The Git account \"x\" is a classic token (scopes: read:packages): it lacks the repo scope" })),
}));

import { signInAs, signOut } from "../helpers/apiAuthMock";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/secretsCrypto";
import { gitCredentials } from "@/lib/gitAccounts";
import { gitEnv } from "@/lib/deploy/git";
import * as accounts from "@/app/api/git-accounts/route";
import * as account from "@/app/api/git-accounts/[id]/route";
import * as apps from "@/app/api/apps/route";
import * as appRoute from "@/app/api/apps/[id]/route";

const req = (method: string, body?: unknown, url = "https://localhost:9444/x") =>
  new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
const p = (id: string) => ({ params: Promise.resolve({ id }) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });

const ALICE = "cuseralice000000000000000002";
const BOB = "cuserbob00000000000000000002";
const REPO = "https://github.com/acme/web";
let endpointId = "";
let projA = "";
let projB = "";
let envA = "";

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate", { env: { ...process.env }, stdio: "ignore" });
  endpointId = (await prisma.endpoint.create({ data: { name: "edge", type: "socket", host: "/x.sock" } })).id;
  await prisma.user.create({ data: { id: ALICE, email: "alice@test.local", name: "Alice", password: "x", role: "operator" } });
  await prisma.user.create({ data: { id: BOB, email: "bob@test.local", name: "Bob", password: "x", role: "operator" } });
  const a = await prisma.project.create({ data: { name: "Shop", slug: "shop", environments: { create: { name: "production", slug: "production" } } }, include: { environments: true } });
  const b = await prisma.project.create({ data: { name: "Blog", slug: "blog" } });
  projA = a.id;
  envA = a.environments[0].id;
  projB = b.id;
}, 60_000);
afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  signOut();
  await prisma.application.deleteMany();
  await prisma.gitAccount.deleteMany();
  await prisma.settings.deleteMany();
});

const asAlice = (extra = {}) => signInAs("operator", { id: ALICE, email: "alice@test.local", ...extra });
const asBob = () => signInAs("operator", { id: BOB, email: "bob@test.local" });
const add = async (body: Record<string, unknown>) => json(await accounts.POST(req("POST", body)));

describe("personal Git accounts", () => {
  it("are private to their owner, with a masked token and the host's default user name", async () => {
    asAlice();
    const mine = await add({ ownerType: "personal", name: "My GitHub", host: "https://github.com/", token: "github_pat_alice" });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ ownerType: "personal", mine: true, canManage: true, host: "github.com", provider: "github", username: "x-access-token", token: "••••••••" });
    expect((await add({ ownerType: "personal", name: "My GitLab", host: "gitlab.com", token: "glpat" })).body.username).toBe("oauth2");
    expect((await add({ ownerType: "personal", name: "My GitHub", host: "github.com", token: "t" })).status).toBe(409);
    expect((await add({ ownerType: "personal", name: "No token", host: "github.com" })).status).toBe(400);
    expect((await add({ ownerType: "personal", name: "Bad host", host: "git hub", token: "t" })).status).toBe(400);

    asBob();
    const list = await json(await accounts.GET(req("GET")));
    expect(list.body).toEqual([]);
    expect((await account.PATCH(req("PATCH", { name: "x" }), p(mine.body.id))).status).toBe(404);
    expect((await account.POST(req("POST"), p(mine.body.id))).status).toBe(404);
    expect((await account.DELETE(req("DELETE"), p(mine.body.id))).status).toBe(404);

    asAlice();
    // A token can't be redirected to another host without entering it again
    expect((await account.PATCH(req("PATCH", { host: "evil.example.com" }), p(mine.body.id))).status).toBe(400);
    expect((await account.PATCH(req("PATCH", { host: "git.example.com", token: "new" }), p(mine.body.id))).status).toBe(200);
    // Test stores the result and its message
    const tested = await json(await account.POST(req("POST", { repo: "https://git.example.com/acme/web" }), p(mine.body.id)));
    expect(tested.body.ok).toBe(false);
    const row = await prisma.gitAccount.findUniqueOrThrow({ where: { id: mine.body.id } });
    expect(row.lastTestOk).toBe(false);
    expect(row.lastTestMessage).toMatch(/repo scope/);
    expect((await account.POST(req("POST", { repo: "git@github.com:acme/web" }), p(mine.body.id))).status).toBe(400);
  });
});

describe("shared Git accounts", () => {
  it("are added by admins for everyone, or by a project's admins for that project", async () => {
    asAlice();
    expect((await add({ name: "Bot", host: "github.com", token: "t" })).status).toBe(403);
    asAlice({ bindings: [{ role: "admin", scopeType: "project", scopeId: projA }] });
    const scoped = await add({ ownerType: "shared", projectId: projA, name: "Shop bot", host: "github.com", token: "github_pat_shop" });
    expect(scoped.status).toBe(201);
    expect(scoped.body).toMatchObject({ projectId: projA, projectName: "Shop", canManage: true });
    expect((await add({ ownerType: "shared", projectId: projB, name: "Blog bot", host: "github.com", token: "t" })).status).toBe(403);

    signInAs("admin");
    expect((await add({ name: "Acme bot", host: "github.com", token: "ghp_acme" })).status).toBe(201);

    asBob();
    const list = await json(await accounts.GET(req("GET")));
    expect(list.body).toHaveLength(2);
    expect(list.body.every((a: { canManage: boolean; token: string }) => !a.canManage && a.token === "••••••••")).toBe(true);
    const forBlog = await json(await accounts.GET(req("GET", undefined, `https://localhost:9444/x?projectId=${projB}`)));
    expect(forBlog.body.map((a: { name: string }) => a.name)).toEqual(["Acme bot"]);
  });
});

describe("which credentials a fetch tries", () => {
  async function seed() {
    const mk = (data: Record<string, unknown>) =>
      prisma.gitAccount.create({ data: { username: "x-access-token", token: encryptSecret(String(data.secret)), ...Object.fromEntries(Object.entries(data).filter(([k]) => k !== "secret")) } as never });
    const global = await mk({ name: "Acme bot", host: "github.com", secret: "tok_global" });
    const shop = await mk({ name: "Shop bot", host: "github.com", secret: "tok_shop", projectId: projA });
    const alice = await mk({ name: "Alice GitHub", host: "github.com", secret: "tok_alice", ownerType: "personal", userId: ALICE });
    const lab = await mk({ name: "GitLab bot", host: "gitlab.com", username: "oauth2", secret: "tok_lab" });
    const corp = await mk({ name: "Corp", host: "git.example.com:8443", secret: "tok_corp" });
    await prisma.settings.create({ data: { id: "singleton", githubToken: encryptSecret("tok_settings") } });
    return { global, shop, alice, lab, corp };
  }
  const labels = async (repo: string, ctx = {}) => (await gitCredentials(repo, ctx)).map((t) => t.label);

  it("tries the app's account, the project's, the shared ones, then the Settings token; none from other hosts", async () => {
    const r = await seed();
    expect(await labels(REPO)).toEqual(['the Git account "Acme bot"', "the Settings GitHub token"]);
    expect(await labels(REPO, { projectId: projA })).toEqual(['the Git account "Shop bot"', 'the Git account "Acme bot"', "the Settings GitHub token"]);
    expect(await labels(REPO, { projectId: projA, gitAccountId: r.alice.id })).toEqual([
      'the Git account "Alice GitHub"',
      'the Git account "Shop bot"',
      'the Git account "Acme bot"',
      "the Settings GitHub token",
    ]);
    // Another project's account can't be borrowed; a GitLab account is never offered to GitHub
    expect(await labels(REPO, { projectId: projB, gitAccountId: r.shop.id })).toEqual(['the Git account "Acme bot"', "the Settings GitHub token"]);
    expect(await labels(REPO, { gitAccountId: r.lab.id })).toEqual(['the Git account "Acme bot"', "the Settings GitHub token"]);
    // Other hosts: only their accounts, and never the GitHub token
    expect(await labels("https://gitlab.com/acme/web")).toEqual(['the Git account "GitLab bot"']);
    expect(await labels("https://git.example.com:8443/acme/web")).toEqual(['the Git account "Corp"']);
    expect(await labels("https://git.example.com/acme/web")).toEqual([]);
  });

  it("sends a token only to its own host, with its user name", async () => {
    await seed();
    const [lab] = await gitCredentials("https://gitlab.com/acme/web");
    const env = gitEnv("https://gitlab.com/acme/web", lab);
    expect(Buffer.from(env.GIT_CONFIG_VALUE_0!.split(" ").pop()!, "base64").toString()).toBe("oauth2:tok_lab");
    expect(gitEnv("https://github.com/acme/web", lab).GIT_CONFIG_COUNT).toBe("0");
    expect(gitEnv("https://gitlab.com.evil.example/acme/web", lab).GIT_CONFIG_COUNT).toBe("0");
  });

  it("skips a disabled user's personal account", async () => {
    const r = await seed();
    await prisma.user.update({ where: { id: ALICE }, data: { disabledAt: new Date() } });
    try {
      expect((await labels(REPO, { projectId: projA, gitAccountId: r.alice.id }))[0]).toBe('the Git account "Shop bot"');
    } finally {
      await prisma.user.update({ where: { id: ALICE }, data: { disabledAt: null } });
    }
  });

  it("lets an app pick an account its editor may use, on the repository's host", async () => {
    const r = await seed();
    const base = { environmentId: envA, endpointId, name: "web", sourceType: "git-compose", gitRepo: REPO, gitBranch: "main" };
    asAlice({ bindings: [{ role: "admin", scopeType: "project", scopeId: projA }] });
    expect((await apps.POST(req("POST", { ...base, gitAccountId: r.lab.id }))).status).toBe(400); // GitLab account for a GitHub repository
    const made = await json(await apps.POST(req("POST", { ...base, gitAccountId: r.alice.id })));
    expect(made.status).toBe(201);
    expect((await json(await appRoute.GET(req("GET"), p(made.body.id)))).body.gitAccountId).toBe(r.alice.id);

    // Bob, also a project admin, can't pick Alice's personal account, but can leave it in place
    signInAs("operator", { id: BOB, email: "bob@test.local", bindings: [{ role: "admin", scopeType: "project", scopeId: projA }] });
    expect((await apps.POST(req("POST", { ...base, name: "web2", gitAccountId: r.alice.id }))).status).toBe(400);
    expect((await appRoute.PATCH(req("PATCH", { gitAccountId: r.alice.id, gitBranch: "dev" }), p(made.body.id))).status).toBe(200);
    expect((await appRoute.PATCH(req("PATCH", { gitAccountId: r.shop.id }), p(made.body.id))).status).toBe(200);

    // An account in use can't be removed
    signInAs("admin");
    const blocked = await json(await account.DELETE(req("DELETE"), p(r.shop.id)));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/web/);
  });
});
