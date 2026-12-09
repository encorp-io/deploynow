/**
 * What DeployNow reads from a source before an AI connection creates an app,
 * and the domain checks: pure functions and checkSource with injected Git and
 * registry. No network, no database writes.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
import fs from "fs";
import path from "path";
import YAML from "yaml";
import { checkSource, composeVariables, databaseEngine, describeCompose, dockerfilePorts, expectedEnvFrom, type CheckDeps } from "@/lib/agent/sourceCheck";
import { checkDns, domainState, isCloudflare, type DomainDeps } from "@/lib/agent/domainCheck";
import { composeRuntimeViolations } from "@/lib/deploy/composePolicy";
import { secretName, secretValue } from "@/lib/mcp/agentTools";
import { auditArgs } from "@/lib/mcp/tools";

function repo(files: Record<string, string>, over: Partial<CheckDeps> = {}): CheckDeps {
  return {
    branchHead: vi.fn(async () => "c".repeat(40)),
    fetchRepo: vi.fn(async (dir: string) => {
      for (const [f, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.writeFileSync(path.join(dir, f), text);
      }
    }),
    imageExists: vi.fn(async () => true),
    ...over,
  };
}

describe("reading a compose file", () => {
  it("finds variables with and without defaults", () => {
    expect(composeVariables("a: ${A}\nb: ${B:-x}\nc: $C\nd: $${NOT}\ne: ${E:?need}\nf: ${A:-y}")).toEqual([
      { key: "A", hasDefault: true },
      { key: "B", hasDefault: true },
      { key: "C", hasDefault: false },
      { key: "E", hasDefault: false },
    ]);
  });

  it("names services, ports, images and databases", () => {
    const doc = YAML.parse(
      [
        "services:",
        '  web: { image: "ghcr.io/acme/web:${TAG:-1.0}", expose: ["3000"] }',
        '  api: { build: ., image: acme/api, ports: ["8080:8080"] }',
        "  db: { image: postgres:16 }",
        "  cache: { image: valkey/valkey:8, container_name: my-cache }",
      ].join("\n"),
    );
    expect(describeCompose(doc)).toEqual({
      services: ["web", "api", "db", "cache"],
      exposedPorts: { web: [3000], api: [8080] },
      images: ["ghcr.io/acme/web:1.0", "postgres:16", "valkey/valkey:8"],
      databases: [
        { service: "db", engine: "postgres" },
        { service: "cache", engine: "redis", container: "my-cache" },
      ],
      published: ["api"],
    });
    expect(databaseEngine("mariadb:11")).toBe("mysql");
    expect(databaseEngine("mongo")).toBe("mongo");
    expect(databaseEngine("nginx")).toBeNull();
    expect(dockerfilePorts("FROM x\nEXPOSE 3000 9090/tcp\nexpose 80")).toEqual([80, 3000, 9090]);
  });

  it("treats secret placeholders in .env.example as missing", () => {
    expect(expectedEnvFrom("APP_URL=https://x\nDB_PASSWORD=change-me\nSTRIPE_SECRET_KEY=\n", "x: ${APP_URL}\ny: ${REDIS_URL:-redis://r}\nz: ${MODE}")).toEqual([
      { key: "APP_URL", secretGuess: false, hasDefault: false },
      { key: "DB_PASSWORD", secretGuess: true, hasDefault: false },
      { key: "STRIPE_SECRET_KEY", secretGuess: true, hasDefault: false },
      { key: "REDIS_URL", secretGuess: false, hasDefault: true },
      { key: "MODE", secretGuess: false, hasDefault: false },
    ]);
    // An example value is a hint, never a default DeployNow applies
    expect(expectedEnvFrom("LOG_LEVEL=info\n", null)).toEqual([{ key: "LOG_LEVEL", secretGuess: false, hasDefault: false, exampleValue: true }]);
  });

  it("lists every policy violation, not only the first", () => {
    const v = composeRuntimeViolations(YAML.parse("services:\n  a:\n    image: x\n    privileged: true\n    network_mode: host\n    volumes: ['/var/run/docker.sock:/var/run/docker.sock']\n"), { slug: "a", proxyNetwork: "dn-proxy" });
    expect(v.length).toBeGreaterThanOrEqual(3);
  });
});

describe("checkSource", () => {
  const compose = "services:\n  web:\n    image: ghcr.io/acme/web:latest\n    expose: ['3000']\n    environment:\n      SECRET: ${SESSION_SECRET}\n  db:\n    image: postgres:16\n";

  it("reads a compose repository", async () => {
    const deps = repo({ "deploy/docker-compose.yml": compose, "deploy/.env.example": "SESSION_SECRET=\nAPP_URL=http://localhost\n" });
    const r = await checkSource({ sourceType: "git-compose", slug: "web", gitRepo: "https://github.com/acme/web.git", gitBranch: "main", composePath: "deploy/docker-compose.yml" }, deps);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.info.services).toEqual(["web", "db"]);
    expect(r.info.exposedPorts).toEqual({ web: [3000] });
    expect(r.info.databases).toEqual([{ service: "db", engine: "postgres" }]);
    expect(r.info.expectedEnv.find((e) => e.key === "SESSION_SECRET")).toEqual({ key: "SESSION_SECRET", secretGuess: true, hasDefault: false });
    expect(deps.imageExists).toHaveBeenCalledTimes(2);
  });

  it("reports a missing branch, file or image instead of throwing", async () => {
    const noBranch = await checkSource(
      { sourceType: "git-compose", slug: "web", gitRepo: "https://github.com/acme/web.git", gitBranch: "nope" },
      repo({}, { branchHead: async () => { throw new Error("Remote branch nope not found"); } }),
    );
    expect(noBranch.ok).toBe(false);
    expect(noBranch.errors.join(" ")).toMatch(/nope/);

    const noFile = await checkSource({ sourceType: "git-compose", slug: "web", gitRepo: "https://github.com/acme/web.git", gitBranch: "main", composePath: "compose.yml" }, repo({ "docker-compose.yml": compose }));
    expect(noFile.ok).toBe(false);
    expect(noFile.errors.join(" ")).toMatch(/compose\.yml/);

    const noImage = await checkSource({ sourceType: "image", slug: "web", image: "ghcr.io/acme/gone:1" }, repo({}, { imageExists: async () => false }));
    expect(noImage.ok).toBe(false);
    expect(noImage.errors.join(" ")).toMatch(/ghcr\.io\/acme\/gone:1/);
  });

  it("refuses files outside the repository", async () => {
    const r = await checkSource(
      { sourceType: "git-compose", slug: "web", gitRepo: "https://github.com/acme/web.git", gitBranch: "main" },
      repo({ "docker-compose.yml": "services:\n  web:\n    image: nginx\n    env_file: ../../etc/passwd\n" }),
    );
    expect(r.ok).toBe(false);
    expect(r.violations.length + r.errors.length).toBeGreaterThan(0);
  });
});

describe("secrets in MCP input", () => {
  it("knows secret names and credential values", () => {
    for (const k of ["DB_PASSWORD", "STRIPE_SECRET_KEY", "GITHUB_TOKEN", "OPENAI_API_KEY", "JWT_PRIVATE"]) expect(secretName(k), k).toBe(true);
    for (const k of ["APP_URL", "OAUTH_REDIRECT_URI", "AUTH_PROVIDER", "PORT", "SMTP_HOST"]) expect(secretName(k), k).toBe(false);
    expect(secretValue("postgres://u:pw@db:5432/x")).toBe(true);
    expect(secretValue("-----BEGIN OPENSSH PRIVATE KEY-----\nx")).toBe(true);
    expect(secretValue("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlLXZhbHVl")).toBe(true);
    expect(secretValue("https://analyst.example.com")).toBe(false);
    expect(secretValue("production")).toBe(false);
  });

  it("keeps secrets out of the audit log whatever the tool", () => {
    const logged = auditArgs("request_env_secrets", {
      appId: "a",
      keys: [{ key: "STRIPE_SECRET_KEY", value: "sk_live_x" }, "DB_PASSWORD"],
      token: "ghp_x",
      nested: { DB_PASSWORD: "p4ss", url: "postgres://u:hunter2@h/db", ok: "fine" },
    });
    expect(logged).not.toMatch(/sk_live_x|ghp_x|hunter2|p4ss/);
    expect(logged).toContain("STRIPE_SECRET_KEY");
    expect(logged).toContain("fine");
  });
});

describe("domains", () => {
  const dns = (a: string[], over: Partial<DomainDeps> = {}): DomainDeps => ({
    resolve4: async () => a,
    resolve6: async () => [],
    resolveCname: async () => [],
    certificateValid: async () => false,
    ...over,
  });

  it("checks DNS against the server's address", async () => {
    expect(await checkDns("a.example.com", ["203.0.113.5"], dns(["203.0.113.5"]))).toMatchObject({ ok: true, expected: "A 203.0.113.5" });
    expect(await checkDns("a.example.com", ["203.0.113.5"], dns(["198.51.100.9"]))).toMatchObject({ ok: false, note: expect.stringContaining("A 203.0.113.5") });
    expect(await checkDns("a.example.com", ["203.0.113.5"], dns([]))).toMatchObject({ ok: false, note: expect.stringContaining("no A") });
    expect(await checkDns("a.example.com", [], dns(["198.51.100.9"]))).toMatchObject({ ok: null });
    expect(isCloudflare("104.16.1.1")).toBe(true);
    expect(isCloudflare("8.8.8.8")).toBe(false);
    expect(await checkDns("a.example.com", ["203.0.113.5"], dns(["104.16.1.1"]))).toMatchObject({ ok: true, note: expect.stringContaining("Cloudflare") });
  });

  it("tells pending, issued and failed certificates apart", async () => {
    const ep = { type: "ssh", host: "203.0.113.5", proxyMode: "managed" };
    const old = new Date(Date.now() - 3_600_000);
    const at = (over: Partial<DomainDeps> = {}) => dns(["203.0.113.5"], over);
    expect((await domainState("a.example.com", ep, { https: true, since: new Date(), deployed: true }, at())).certificate).toBe("pending");
    expect((await domainState("a.example.com", ep, { https: true, since: old, deployed: true }, at())).certificate).toBe("failed");
    expect((await domainState("a.example.com", ep, { https: true, since: old, deployed: true }, at({ certificateValid: async () => true }))).certificate).toBe("issued");
    expect((await domainState("a.example.com", ep, { https: false, deployed: true }, at())).certificate).toBe("none");
  });
});
