import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import { execFileSync, spawn } from "child_process";
import type { AddressInfo } from "net";
import { checkout, explainGitAccess, gitAccessFailure, usableTokens } from "@/lib/deploy/git";
import { remoteBranchHead } from "@/lib/apps/autoUpdate";

describe("git access errors", () => {
  it("recognises GitHub's answers", () => {
    expect(gitAccessFailure(["remote: Write access to repository not granted.", "fatal: unable to access 'x': The requested URL returned error: 403"])).toBe("denied");
    expect(gitAccessFailure(["fatal: could not read Username for 'https://github.com': terminal prompts disabled"])).toBe("unauthenticated");
    expect(gitAccessFailure(["remote: Repository not found.", "fatal: repository 'x' not found"])).toBe("not-found");
    expect(gitAccessFailure(["fatal: couldn't find remote ref refs/heads/nope"])).toBeNull();
  });
  it("explains a 403 as a missing read permission, naming the tokens but not their values", () => {
    const msg = explainGitAccess("denied", "https://github.com/acme/app", ["the Settings GitHub token", 'the registry login "ghcr"']);
    expect(msg).toMatch(/the Settings GitHub token and the registry login "ghcr"/);
    expect(msg).toMatch(/Contents: Read-only/);
    expect(msg).toMatch(/Resource owner acme/);
    expect(msg).toMatch(/acme\/app/);
  });
  it("says when no token is set", () => {
    expect(explainGitAccess("unauthenticated", "https://github.com/acme/app", [])).toMatch(/no Git account for github\.com/);
  });
  it("uses GitHub's API answer instead of the general advice when there is one", () => {
    const msg = explainGitAccess("denied", "https://github.com/acme/app", ["the Settings GitHub token"], ["The Settings GitHub token is a classic token (scopes: read:packages): it lacks the repo scope."]);
    expect(msg).toMatch(/lacks the repo scope/);
    expect(msg).not.toMatch(/Contents: Read-only/);
  });
  it("keeps Git-account advice general on other hosts", () => {
    expect(explainGitAccess("denied", "https://gitlab.com/acme/app", ['the Git account "Lab"'])).toMatch(/gitlab\.com refused the Git account "Lab"/);
  });
  it("sends a Git account only to its host", () => {
    const acct = { label: "a", token: "t", host: "gitlab.com", username: "oauth2" };
    expect(usableTokens("https://gitlab.com/o/r", [acct])).toHaveLength(1);
    expect(usableTokens("https://github.com/o/r", [acct])).toHaveLength(0);
  });
  it("keeps tokens to GitHub hosts, each once", () => {
    expect(usableTokens("https://github.com/o/r", "t1")).toEqual([{ label: "the Settings GitHub token", token: "t1" }]);
    expect(usableTokens("https://gitlab.com/o/r", "t1")).toEqual([]);
    const list = usableTokens("https://github.com/o/r", [
      { label: "a", token: "t1" },
      { label: "b", token: "" },
      { label: "c", token: "t1" },
      { label: "d", token: "t2" },
    ]);
    expect(list.map((t) => t.label)).toEqual(["a", "d"]);
  });
});

/**
 * A Git smart-HTTP server (git http-backend) that behaves like GitHub with a
 * fine-grained token: the wrong token gets 403 "Write access to repository not
 * granted", only GOOD may read.
 */
describe("fetching with several tokens", () => {
  let root = "";
  let server: http.Server;
  let repoUrl = "";
  const seen: string[] = [];

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "dn-git-test-"));
    const work = path.join(root, "work");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: root } });
    fs.mkdirSync(work);
    git(work, "init", "--quiet", "-b", "main");
    fs.writeFileSync(path.join(work, "docker-compose.yml"), "services: {}\n");
    git(work, "add", ".");
    git(work, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "first");
    git(root, "clone", "--quiet", "--bare", work, path.join(root, "app.git"));
    git(path.join(root, "app.git"), "config", "http.receivepack", "false");
    git(root, "clone", "--quiet", "--bare", work, path.join(root, "public.git"));

    server = http.createServer((req, res) => {
      const auth = req.headers.authorization ?? "";
      const user = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString() : "";
      seen.push(user);
      const url = new URL(req.url!, "http://x");
      const isPublic = url.pathname.startsWith("/public.git/");
      // GitHub: a public repository reads without a token, but a bad token is still refused
      if (isPublic && user && user !== "x-access-token:GOOD") {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' });
        return res.end();
      }
      if (isPublic) {
        // fall through to the backend
      } else if (!user) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' });
        return res.end();
      } else if (user !== "x-access-token:GOOD") {
        res.writeHead(403, { "Content-Type": "text/plain" });
        return res.end("Write access to repository not granted.\n");
      }
      const env: Record<string, string> = {
          PATH: process.env.PATH ?? "",
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method ?? "GET",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          HTTP_GIT_PROTOCOL: (req.headers["git-protocol"] as string) ?? "",
      };
      const cgi = spawn("git", ["http-backend"], { env: env as NodeJS.ProcessEnv });
      req.pipe(cgi.stdin);
      const chunks: Buffer[] = [];
      cgi.stdout.on("data", (c: Buffer) => chunks.push(c));
      cgi.on("close", () => {
        const out = Buffer.concat(chunks);
        const sep = out.indexOf("\r\n\r\n");
        const head = out.subarray(0, sep).toString().split("\r\n");
        const headers: Record<string, string> = {};
        let status = 200;
        for (const h of head) {
          const [k, ...v] = h.split(":");
          if (k.toLowerCase() === "status") status = parseInt(v.join(":"), 10);
          else headers[k] = v.join(":").trim();
        }
        res.writeHead(status, headers);
        res.end(out.subarray(sep + 4));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    repoUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/app.git`;
    process.env.GITHUB_HOSTS = "127.0.0.1";
  });

  afterAll(() => {
    delete process.env.GITHUB_HOSTS;
    server?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("falls back to the next token when GitHub refuses one, without logging token values", async () => {
    const dir = fs.mkdtempSync(path.join(root, "co-"));
    const log: string[] = [];
    const res = await checkout(dir, repoUrl, { branch: "main" }, {
      tokens: [
        { label: "the Settings GitHub token", token: "BAD" },
        { label: 'the registry login "ghcr"', token: "GOOD" },
      ],
      log: (l) => log.push(l),
    });
    expect(res.message).toBe("first");
    expect(fs.existsSync(path.join(dir, "docker-compose.yml"))).toBe(true);
    expect(log.join("\n")).toMatch(/refused the Settings GitHub token; trying the registry login "ghcr"/);
    expect(log.join("\n")).not.toMatch(/BAD|GOOD/);
  });

  it("explains the 403 when no token can read the repository", async () => {
    const dir = fs.mkdtempSync(path.join(root, "co-"));
    await expect(
      checkout(dir, repoUrl, { branch: "main" }, { token: "BAD", log: () => {} }),
    ).rejects.toThrow(/GitHub refused the Settings GitHub token .*Contents: Read-only/);
  });

  it("still reads a public repository when every token is stale", async () => {
    const publicUrl = repoUrl.replace(/app\.git$/, "public.git");
    const dir = fs.mkdtempSync(path.join(root, "co-"));
    const log: string[] = [];
    const res = await checkout(dir, publicUrl, { branch: "main" }, { tokens: [{ label: "an old token", token: "STALE" }], log: (l) => log.push(l) });
    expect(res.message).toBe("first");
    expect(log.join("\n")).toMatch(/trying without a token/);
    expect(await remoteBranchHead(publicUrl, "main", "STALE")).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reads the branch head with the token that works", async () => {
    const head = await remoteBranchHead(repoUrl, "main", [
      { label: "a", token: "BAD" },
      { label: "b", token: "GOOD" },
    ]);
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    await expect(remoteBranchHead(repoUrl, "main", "BAD")).rejects.toThrow(/Couldn't read main from the repository\. GitHub refused/);
  });
});
