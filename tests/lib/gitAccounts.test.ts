/**
 * Why GitHub refuses a token, from its API (git only says 403 "Write access to
 * repository not granted"), and testing a Git account. GitHub is faked.
 */
import { describe, it, expect, vi } from "vitest";
import type { GitAccount } from "@prisma/client";
import { diagnoseGithubAccess, githubTokenKind, testGitAccount } from "@/lib/gitAccounts";
import { encryptSecret } from "@/lib/secretsCrypto";

const REPO = "https://github.com/acme/web";
const fake = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers })) as unknown as typeof fetch;
const cred = (token: string) => ({ label: "the Git account \"Bot\"", token });

describe("githubTokenKind", () => {
  it("tells token types apart by prefix", () => {
    expect(githubTokenKind("github_pat_x")).toBe("fine-grained token");
    expect(githubTokenKind("ghp_x")).toBe("classic token");
    expect(githubTokenKind("whatever")).toBe("token");
  });
});

describe("diagnoseGithubAccess", () => {
  it("names a classic token without the repo scope", async () => {
    const f = fake(404, { message: "Not Found" }, { "x-oauth-scopes": "read:packages" });
    const msg = await diagnoseGithubAccess(REPO, cred("ghp_abc"), f);
    expect(msg).toMatch(/classic token \(scopes: read:packages\): it lacks the repo scope/);
    expect(msg).not.toMatch(/ghp_abc/);
    expect((f as unknown as { mock: { calls: [string][] } }).mock.calls[0][0]).toBe("https://api.github.com/repos/acme/web");
  });
  it("tells a fine-grained token what to set", async () => {
    const msg = await diagnoseGithubAccess(REPO, cred("github_pat_abc"), fake(404, { message: "Not Found" }));
    expect(msg).toMatch(/fine-grained token and can't see acme\/web: set Resource owner to acme/);
  });
  it("spots SAML SSO and organization policies", async () => {
    expect(await diagnoseGithubAccess(REPO, cred("ghp_x"), fake(403, { message: "Resource protected by organization SAML enforcement." }, { "x-github-sso": "required; url=https://github.com/orgs/acme/sso", "x-oauth-scopes": "repo" }))).toMatch(/SAML SSO.*Configure SSO → Authorize/);
    expect(await diagnoseGithubAccess(REPO, cred("github_pat_x"), fake(403, { message: "`acme` forbids access via a fine-grained personal access tokens if the token's lifetime is greater than 90 days." }))).toMatch(/forbids access/);
  });
  it("says when the token itself is dead", async () => {
    expect(await diagnoseGithubAccess(REPO, cred("ghp_x"), fake(401, { message: "Bad credentials" }))).toMatch(/invalid, expired or revoked/);
  });
  it("points at Contents when the API can see the repository but git can't read it", async () => {
    expect(await diagnoseGithubAccess(REPO, cred("github_pat_x"), fake(200, { private: true, permissions: { pull: true } }))).toMatch(/Contents: Read-only/);
  });
  it("stays quiet off GitHub or when GitHub can't be reached", async () => {
    expect(await diagnoseGithubAccess("https://gitlab.com/acme/web", cred("x"), fake(404, {}))).toBe("");
    const down = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await diagnoseGithubAccess(REPO, cred("ghp_x"), down)).toBe("");
  });
});

describe("testGitAccount", () => {
  const account = (over: Partial<GitAccount> = {}) =>
    ({ id: "a", name: "Bot", host: "github.com", username: "x-access-token", token: encryptSecret("ghp_abc"), ownerType: "shared", userId: null, projectId: null, createdBy: "", lastTestAt: null, lastTestOk: null, lastTestMessage: "", createdAt: new Date(), updatedAt: new Date(), ...over }) as GitAccount;

  it("reads the repository with the account alone, no anonymous retry", async () => {
    const lsRemote = vi.fn(async () => ["0123 HEAD"]);
    const r = await testGitAccount(account(), REPO, { lsRemote: lsRemote as never });
    expect(r).toEqual({ ok: true, message: "Can read acme/web" });
    expect(lsRemote).toHaveBeenCalledWith(REPO, { flags: [], refs: ["HEAD"] }, [expect.objectContaining({ token: "ghp_abc", host: "github.com" })], { anonymous: false });
  });
  it("explains a refusal with GitHub's answer", async () => {
    const lsRemote = vi.fn(async () => { throw new Error("GitHub refused …"); });
    const r = await testGitAccount(account(), REPO, { lsRemote: lsRemote as never, fetch: fake(404, {}, { "x-oauth-scopes": "read:packages" }) });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/lacks the repo scope/);
  });
  it("refuses a repository on another host", async () => {
    expect((await testGitAccount(account(), "https://gitlab.com/acme/web")).message).toMatch(/isn't on github\.com/);
  });
  it("checks a GitHub token without a repository, and warns about a missing repo scope", async () => {
    const r = await testGitAccount(account(), undefined, { fetch: fake(200, { login: "acme-bot" }, { "x-oauth-scopes": "read:packages" }) });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Signed in as acme-bot \(classic token, scopes: read:packages\)\. Without the repo scope/);
    expect((await testGitAccount(account({ host: "gitlab.com" }), undefined)).message).toMatch(/Give a repository/);
  });
});
