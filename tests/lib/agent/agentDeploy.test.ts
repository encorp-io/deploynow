/**
 * An AI connection sets up a service end to end over MCP (lib/mcp/agentTools.ts):
 * project, app from a compose repository, plain variables, secrets through a
 * request a person answers, domain, readiness and the confirmed first deploy.
 * Real routes, OAuth, apiAuth and database; Git, registries, DNS and Docker are
 * stubbed. The hard rule under test: no MCP tool takes or returns a secret.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { execSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";

const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const d = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "dn-agent-"));
  process.env.DATABASE_URL = `file:${d}/agent.db`;
  process.env.DEPLOYNOW_DATA_DIR = d;
  return {
    dir: d as string,
    headers: new Headers(),
    session: null as unknown,
    repo: {} as Record<string, string>,
  };
});
vi.mock("next/headers", () => ({ headers: async () => h.headers }));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/endpoints", () => ({ dockerFor: vi.fn(async () => { throw new Error("no docker in tests"); }) }));
vi.mock("@/lib/deploy/runner", () => ({ teardownApplication: vi.fn(async () => {}), runDeployment: vi.fn() }));
vi.mock("@/lib/registryDigests", async (orig) => ({ ...(await orig<object>()), registryDigests: vi.fn(async () => ({ digest: "sha256:" + "a".repeat(64), platforms: {} })) }));
vi.mock("@/lib/apps/autoUpdate", async (orig) => ({ ...(await orig<object>()), remoteBranchHead: vi.fn(async () => "b".repeat(40)) }));
vi.mock("@/lib/deploy/git", async (orig) => ({
  ...(await orig<object>()),
  checkout: vi.fn(async (dir: string) => {
    for (const [file, text] of Object.entries(h.repo)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
  }),
}));
vi.mock("dns/promises", () => {
  const none = async () => [];
  return { default: { resolve4: none, resolve6: none, resolveCname: none }, resolve4: none, resolve6: none, resolveCname: none };
});
vi.mock("@/lib/jobs", async (orig) => {
  const { prisma } = await import("@/lib/prisma");
  return {
    ...(await orig<object>()),
    enqueueDeploy: vi.fn(async (applicationId: string, o: { trigger: string }) => prisma.deployment.create({ data: { applicationId, trigger: o.trigger } })),
  };
});

import { prisma } from "@/lib/prisma";
import { registerClient } from "@/lib/oauth/clients";
import { approve, checkAuthorizeRequest, exchangeCode, pkceChallenge } from "@/lib/oauth/server";
import * as mcpRoute from "@/app/api/mcp/route";
import * as requestRoute from "@/app/api/agent/requests/[id]/route";
import * as agentPage from "@/app/api/projects/[id]/agent/route";
import { decryptSecret } from "@/lib/secretsCrypto";
import { remoteBranchHead } from "@/lib/apps/autoUpdate";

const ISS = "https://localhost:9444";
const RES = `${ISS}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const SECRET = "sk_live_" + "Z".repeat(24);

let admin: { id: string; role: string; email: string };
let operator: { id: string; role: string; email: string };
let endpointId: string;
/** Every MCP response body, to check that no secret ever went out */
const seen: string[] = [];

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate", { env: { ...process.env }, stdio: "ignore" });
  admin = await prisma.user.create({ data: { email: "root@acme.com", name: "Root", password: "x", role: "admin" } });
  operator = await prisma.user.create({ data: { email: "ops@acme.com", name: "Ops", password: "x", role: "operator" } });
  endpointId = (await prisma.endpoint.create({ data: { name: "edge", type: "socket", host: "/x.sock", proxyMode: "managed" } })).id;
}, 60_000);
afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync(h.dir, { recursive: true, force: true });
});
beforeEach(() => {
  h.headers = new Headers();
  h.session = null;
  h.repo = {
    "docker-compose.yml": [
      "services:",
      "  web:",
      "    image: ghcr.io/acme/analyst:latest",
      "    env_file: .env",
      "    environment:",
      "      DATABASE_URL: postgres://app:${POSTGRES_PASSWORD}@db:5432/app",
      "    expose: ['3000']",
      "  db:",
      "    image: postgres:16",
      "    environment:",
      "      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}",
      "    volumes: [data:/var/lib/postgresql/data]",
      "volumes:",
      "  data: {}",
      "",
    ].join("\n"),
    ".env.example": "# Public URL\nAPP_URL=https://example.com\n# Secret\nSTRIPE_SECRET_KEY=\nPOSTGRES_PASSWORD=change-me\n",
  };
});

async function connect(user: { id: string; role: string }, role = "operator", projectIds?: string[]) {
  const { response, row } = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({ response_type: "code", client_id: response.client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", resource: RES, state: "s" });
  const check = await checkAuthorizeRequest(params, { issuer: ISS, mcpResource: RES });
  if (!check.ok) throw new Error("authorize failed");
  const { redirect } = await approve(user, check.req, role, { issuer: ISS, mcpResource: RES }, projectIds);
  const code = new URL(redirect).searchParams.get("code")!;
  const tokens = await exchangeCode(row, new URLSearchParams({ code, code_verifier: verifier, redirect_uri: REDIRECT, resource: RES }), RES);
  return tokens.access_token as string;
}

let rpcId = 0;
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  h.session = null;
  h.headers = new Headers({ authorization: `Bearer ${token}` });
  const res = await mcpRoute.POST(
    new Request(RES, {
      method: "POST",
      headers: { host: "localhost:9444", "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const text = await res.text();
  seen.push(text);
  const body = JSON.parse(text);
  const out = body.result?.content?.[0]?.text ?? "";
  let data: Record<string, unknown> | string = out;
  try {
    data = JSON.parse(out);
  } catch {
    /* plain-text error */
  }
  return { error: body.result?.isError === true, data: data as Record<string, any>, text: out }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function asPerson(user: { id: string }) {
  const s = await prisma.session.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  h.headers = new Headers();
  h.session = { user: { id: user.id, sid: s.id } };
}

async function answer(id: string, body: unknown) {
  const res = await requestRoute.POST(
    new Request(`${ISS}/api/agent/requests/${id}`, { method: "POST", headers: { host: "localhost:9444", "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() };
}

describe("setting up a service over MCP", () => {
  it("goes from nothing to a confirmed first deploy without a secret passing through MCP", async () => {
    const token = await connect(operator);

    // Project: created once, then returned as is
    const p = await tool(token, "create_project", { name: "Encorp Analyst", environments: ["staging"], defaultEndpointId: endpointId });
    expect(p.error).toBe(false);
    expect(p.data).toMatchObject({ created: true, slug: "encorp-analyst" });
    const again = await tool(token, "create_project", { name: "Encorp Analyst" });
    expect(again.data).toMatchObject({ created: false, projectId: p.data.projectId });
    const projectId = p.data.projectId as string;
    const prodEnv = (p.data.environments as { id: string; slug: string }[]).find((e) => e.slug === "production")!.id;
    expect((p.data.environments as unknown[]).length).toBe(2);

    // App: dry run first, nothing saved
    const source = { type: "compose", repo: "acme/analyst", branch: "main", composeFile: "docker-compose.yml" };
    const dry = await tool(token, "create_app", { environmentId: prodEnv, name: "Analyst", source, dry_run: true });
    expect(dry.data).toMatchObject({ dryRun: true, valid: true });
    expect(await prisma.application.count()).toBe(0);
    expect(JSON.stringify(dry.data)).toContain("STRIPE_SECRET_KEY");

    const made = await tool(token, "create_app", { environmentId: prodEnv, name: "Analyst", source });
    expect(made.error).toBe(false);
    expect(made.data).toMatchObject({ created: true, status: "new" });
    const appId = made.data.appId as string;
    expect(await prisma.application.findUniqueOrThrow({ where: { id: appId } })).toMatchObject({ sourceType: "git-compose", createdVia: expect.stringMatching(/^mcp:oauth:/) });
    // Same call again: the same app
    expect((await tool(token, "create_app", { environmentId: prodEnv, name: "Analyst", source })).data).toMatchObject({ created: false, appId });

    // Plain values go in; secrets are refused by flag, name and value
    expect((await tool(token, "set_app_env", { appId, set: [{ key: "APP_URL", value: "https://analyst.example.com" }] })).error).toBe(false);
    for (const v of [
      { key: "STRIPE_SECRET_KEY", value: SECRET },
      { key: "WHATEVER", value: SECRET, secret: true },
      { key: "DATABASE_URL", value: "postgres://app:hunter2@db/app" },
      { key: "SIGNING", value: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" },
    ]) {
      const r = await tool(token, "set_app_env", { appId, set: [v] });
      expect(r.error, v.key).toBe(true);
      expect(r.text).toContain("request_env_secrets");
    }

    // Not ready: the secrets are missing
    const notReady = await tool(token, "get_app_readiness", { appId });
    expect(notReady.data.ready).toBe(false);
    expect((notReady.data.missing as { key?: string }[]).map((m) => m.key)).toEqual(expect.arrayContaining(["STRIPE_SECRET_KEY", "POSTGRES_PASSWORD"]));
    const refused = await tool(token, "deploy_app", { appId });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("isn't ready");
    expect((await tool(token, "deploy_app", { appId, force: true })).text).toContain("Only admins");

    // request_env_secrets takes names only
    expect((await tool(token, "request_env_secrets", { appId, keys: [{ key: "STRIPE_SECRET_KEY", value: SECRET }] })).error).toBe(true);
    const ask = await tool(token, "request_env_secrets", { appId, keys: ["STRIPE_SECRET_KEY", { key: "POSTGRES_PASSWORD", generate: "hex-24" }] });
    expect(ask.error).toBe(false);
    expect(ask.data.url).toBe(`${ISS}/agent/requests/${ask.data.requestId}`);
    // Asking again returns the same open request
    expect((await tool(token, "request_env_secrets", { appId, keys: ["POSTGRES_PASSWORD", "STRIPE_SECRET_KEY"] })).data.requestId).toBe(ask.data.requestId);

    // The connection itself can't answer its own request
    h.headers = new Headers({ authorization: `Bearer ${token}` });
    h.session = null;
    expect((await answer(ask.data.requestId as string, { values: { STRIPE_SECRET_KEY: SECRET } })).status).toBe(403);

    // The person fills it in DeployNow
    await asPerson(operator);
    expect((await answer(ask.data.requestId as string, { values: {} })).status).toBe(400);
    const filled = await answer(ask.data.requestId as string, { values: { STRIPE_SECRET_KEY: SECRET } });
    expect(filled.status).toBe(200);
    expect(filled.body.generated).toEqual([{ key: "POSTGRES_PASSWORD", value: expect.stringMatching(/^[0-9a-f]{48}$/) }]);
    const stored = JSON.parse((await prisma.application.findUniqueOrThrow({ where: { id: appId } })).env) as { key: string; kind: string; value: string }[];
    const stripe = stored.find((e) => e.key === "STRIPE_SECRET_KEY")!;
    expect(stripe.kind).toBe("secret");
    expect(decryptSecret(stripe.value)).toBe(SECRET);
    expect((await answer(ask.data.requestId as string, { values: { STRIPE_SECRET_KEY: "again" } })).status).toBe(409);

    // The agent sees which names are filled, never the values
    const status = await tool(token, "get_secret_request", { requestId: ask.data.requestId });
    expect(status.data).toMatchObject({ status: "completed", filled: expect.arrayContaining(["STRIPE_SECRET_KEY", "POSTGRES_PASSWORD"]), missing: [] });
    // and can't overwrite a secret with a plain value
    expect((await tool(token, "set_app_env", { appId, set: [{ key: "POSTGRES_PASSWORD", value: "x" }] })).error).toBe(true);

    // Domain, then ready (DNS is only a warning)
    const dom = await tool(token, "add_domain", { appId, host: "analyst.example.com", port: 3000, service: "web" });
    expect(dom.error).toBe(false);
    const ready = await tool(token, "get_app_readiness", { appId });
    expect(ready.data).toMatchObject({ ready: true, missing: [] });

    // First deploy waits for the person
    const first = await tool(token, "deploy_app", { appId });
    expect(first.data).toMatchObject({ confirmationRequired: true, url: expect.stringContaining("/agent/requests/") });
    expect(await prisma.deployment.count({ where: { applicationId: appId } })).toBe(0);
    await asPerson(operator);
    const confirmed = await answer(first.data.requestId as string, { decision: "confirm" });
    expect(confirmed.status).toBe(200);
    expect(await prisma.deployment.count({ where: { applicationId: appId } })).toBe(1);
    const conf = await tool(token, "get_confirmation", { requestId: first.data.requestId });
    expect(conf.data).toMatchObject({ status: "completed", result: { deploymentId: expect.any(String) } });
    // Later deploys run at once
    expect((await tool(token, "deploy_app", { appId })).data).toMatchObject({ status: "queued" });

    // What the agent did: the actions with their input, no secret
    await asPerson(admin);
    const page = await agentPage.GET(new Request(`${ISS}/api/projects/${projectId}/agent`, { headers: { host: "localhost:9444" } }), { params: Promise.resolve({ id: projectId }) });
    const pageText = await page.text();
    expect(page.status).toBe(200);
    const pageBody = JSON.parse(pageText);
    expect((pageBody.events as { action: string }[]).length).toBeGreaterThan(5);
    expect((pageBody.requests as unknown[]).length).toBe(2);
    expect(pageText).not.toContain(SECRET);

    // Nothing that went out over MCP, and nothing in the audit log, has a secret value
    const generated = filled.body.generated[0].value as string;
    for (const text of seen) {
      expect(text).not.toContain("ZZZZZZZZZZZZ");
      expect(text).not.toContain(generated);
    }
    const audit = JSON.stringify(await prisma.auditEvent.findMany());
    expect(audit).not.toContain("ZZZZZZZZZZZZ");
    expect(audit).not.toContain(generated);
    expect(audit).not.toContain("hunter2");
  });

  it("reports every compose policy violation and creates nothing", async () => {
    const token = await connect(admin, "admin");
    const p = await tool(token, "create_project", { name: "Bad", defaultEndpointId: endpointId });
    const env = (p.data.environments as { id: string }[])[0].id;
    h.repo = { "docker-compose.yml": "services:\n  web:\n    image: nginx\n    privileged: true\n    volumes: ['/etc:/host-etc']\n    network_mode: host\n" };
    const r = await tool(token, "create_app", { environmentId: env, name: "Bad", source: { type: "compose", repo: "acme/bad", branch: "main" }, dry_run: true });
    expect(r.data.valid).toBe(false);
    expect((r.data.violations as unknown[]).length).toBeGreaterThanOrEqual(3);
    const real = await tool(token, "create_app", { environmentId: env, name: "Bad", source: { type: "compose", repo: "acme/bad", branch: "main" } });
    expect(real.error).toBe(true);
    expect(await prisma.application.count({ where: { name: "Bad" } })).toBe(0);
  });

  it("keeps a project-limited connection inside its projects", async () => {
    const adminToken = await connect(admin, "admin");
    const other = await tool(adminToken, "create_project", { name: "Other", defaultEndpointId: endpointId });
    const otherEnv = (other.data.environments as { id: string }[])[0].id;
    const otherApp = await tool(adminToken, "create_app", { environmentId: otherEnv, name: "Hidden", source: { type: "image", image: "nginx", tag: "1" } });
    expect(otherApp.error).toBe(false);

    const mine = await tool(adminToken, "create_project", { name: "Mine", defaultEndpointId: endpointId });
    const token = await connect(operator, "operator", [mine.data.projectId as string]);
    const list = await tool(token, "list_projects");
    expect(JSON.stringify(list.data)).not.toContain("Hidden");
    expect((await tool(token, "get_app", { appId: otherApp.data.appId })).error).toBe(true);
    expect((await tool(token, "set_app_env", { appId: otherApp.data.appId, set: [{ key: "A", value: "1" }] })).error).toBe(true);
    expect((await tool(token, "create_app", { environmentId: otherEnv, name: "Sneaky", source: { type: "image", image: "nginx" } })).error).toBe(true);
    // Reading the endpoint is allowed (Docker is stubbed out here), its logs are not
    expect((await tool(token, "list_containers", { endpointId })).text).not.toMatch(/permission|not allowed|forbidden/i);
    const logs = await tool(token, "container_logs", { endpointId, containerId: "abc" });
    expect(logs.error).toBe(true);
    expect(logs.text).toMatch(/permission|not allowed|forbidden|can't/i);

    // What it creates joins its limit
    const own = await tool(token, "create_project", { name: "Created By Agent", defaultEndpointId: endpointId });
    expect(own.error).toBe(false);
    const ownEnv = (own.data.environments as { id: string }[])[0].id;
    expect((await tool(token, "create_app", { environmentId: ownEnv, name: "Fresh", source: { type: "image", image: "nginx" } })).error).toBe(false);
  });

  it("checks the source again when the branch moves", async () => {
    const token = await connect(admin, "admin");
    const p = await tool(token, "create_project", { name: "Moving", defaultEndpointId: endpointId });
    const env = (p.data.environments as { id: string }[])[0].id;
    h.repo = { "docker-compose.yml": "services:\n  web:\n    image: nginx\n    expose: ['80']\n", ".env.example": "LOG_LEVEL=info\n" };
    const app = await tool(token, "create_app", { environmentId: env, name: "Mover", source: { type: "compose", repo: "acme/mover", branch: "main" } });
    const first = await tool(token, "get_app_readiness", { appId: app.data.appId });
    expect(first.data.ready).toBe(true);
    // The example value of a plain variable is a warning, not a blocker
    expect(JSON.stringify(first.data.warnings)).toContain("LOG_LEVEL");

    // A new commit needs a secret: readiness sees it
    h.repo = { "docker-compose.yml": "services:\n  web:\n    image: nginx\n    environment:\n      K: ${NEW_API_KEY}\n" };
    vi.mocked(remoteBranchHead).mockResolvedValue("d".repeat(40));
    try {
      const after = await tool(token, "get_app_readiness", { appId: app.data.appId });
      expect(after.data.ready).toBe(false);
      expect((after.data.missing as { key?: string }[]).map((m) => m.key)).toContain("NEW_API_KEY");
    } finally {
      vi.mocked(remoteBranchHead).mockResolvedValue("b".repeat(40));
    }
  });

  it("shows a project-limited connection only its projects' backup runs", async () => {
    const dest = await prisma.backupDestination.create({ data: { name: "r2", endpointUrl: "https://x.r2.cloudflarestorage.com", bucket: "b", accessKeyId: "a", secretKey: "enc" } });
    const repo = await prisma.backupRepo.create({ data: { destinationId: dest.id, scope: endpointId, password: "enc" } });
    const adminToken = await connect(admin, "admin");
    const mk = async (name: string) => {
      const pr = await tool(adminToken, "create_project", { name, defaultEndpointId: endpointId });
      const env = (pr.data.environments as { id: string }[])[0].id;
      const a = await tool(adminToken, "create_app", { environmentId: env, name: `${name} app`, source: { type: "image", image: "nginx" } });
      const policy = await prisma.backupPolicy.create({ data: { name, endpointId, destinationId: dest.id, sources: JSON.stringify([{ type: "app", applicationId: a.data.appId }]) } });
      const run = await prisma.backupRun.create({ data: { policyId: policy.id, repoId: repo.id, kind: "backup", log: `log of ${name}` } });
      return { projectId: pr.data.projectId as string, run: run.id };
    };
    const mine = await mk("Runs Mine");
    const theirs = await mk("Runs Theirs");
    const token = await connect(operator, "operator", [mine.projectId]);
    const list = await tool(token, "list_backup_runs");
    expect((list.data as unknown as { id: string }[]).map((r) => r.id)).toEqual([mine.run]);
    expect((await tool(token, "get_backup_run", { runId: mine.run })).error).toBe(false);
    expect((await tool(token, "get_backup_run", { runId: theirs.run })).error).toBe(true);
    expect(JSON.stringify(await tool(token, "list_backup_runs", { limit: 100 }))).not.toContain("log of Runs Theirs");
  });

  it("limits new apps per connection per day", async () => {
    process.env.MCP_MAX_APPS_PER_DAY = "2";
    try {
      const token = await connect(admin, "admin");
      const p = await tool(token, "create_project", { name: "Busy", defaultEndpointId: endpointId });
      const env = (p.data.environments as { id: string }[])[0].id;
      for (const n of ["a1", "a2"]) expect((await tool(token, "create_app", { environmentId: env, name: n, source: { type: "image", image: "nginx" } })).error).toBe(false);
      const third = await tool(token, "create_app", { environmentId: env, name: "a3", source: { type: "image", image: "nginx" } });
      expect(third.error).toBe(true);
      expect(third.text).toMatch(/2 apps/);
    } finally {
      delete process.env.MCP_MAX_APPS_PER_DAY;
    }
  });

  it("offers no tool that deletes projects, apps, environments, volumes or databases", async () => {
    const token = await connect(admin, "admin");
    h.headers = new Headers({ authorization: `Bearer ${token}` });
    const res = await mcpRoute.POST(new Request(RES, { method: "POST", headers: { host: "localhost:9444", "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));
    const names = ((await res.json()).result.tools as { name: string }[]).map((t) => t.name);
    expect(names.filter((n) => /delete|remove|destroy|drop/.test(n))).toEqual(["remove_domain", "delete_backup_policy"]);
  });
});
