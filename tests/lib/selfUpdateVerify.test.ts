import { describe, it, expect, vi, beforeEach } from "vitest";
import type Docker from "dockerode";
import { OFFICIAL_REPO, SIGNER_WORKFLOW, cosignExecDenied, repoDigestOf, releaseDigest, runCosign, signerFor, verifyTarget, type CosignRunner } from "@/lib/selfUpdate/verify";
import { nextImageRef } from "@/lib/selfUpdate/shared";

const DIGEST = `${OFFICIAL_REPO}@sha256:${"a".repeat(64)}`;
const pulled = { Id: "sha256:img", RepoDigests: [`other.io/x@sha256:${"b".repeat(64)}`, DIGEST] };
const docker = {} as Docker;

const okCosign = () => vi.fn<CosignRunner>(async () => ({ code: 0, output: "Verification for … The cosign claims were validated" }));
const fetchWith = (status: number, body = "") => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

beforeEach(() => {
  delete process.env.DEPLOYNOW_VERIFY_IMAGES;
  delete process.env.DEPLOYNOW_IMAGE_SIGNER;
});

describe("which signature an image needs", () => {
  it("a release is signed by the workflow run for its own tag", () => {
    expect(signerFor(OFFICIAL_REPO, "2.1.0")).toEqual({ identity: `${SIGNER_WORKFLOW}@refs/tags/v2.1.0`, issuer: "https://token.actions.githubusercontent.com" });
    expect(signerFor(OFFICIAL_REPO, "v2.1.0-rc.1")?.identity).toBe(`${SIGNER_WORKFLOW}@refs/tags/v2.1.0-rc.1`);
  });

  it("edge by main, latest and 2.1 by some stable release tag", () => {
    expect(signerFor(OFFICIAL_REPO, "edge")?.identity).toBe(`${SIGNER_WORKFLOW}@refs/heads/main`);
    const re = new RegExp(signerFor(OFFICIAL_REPO, "latest")!.identityRegexp!);
    expect(re.test(`${SIGNER_WORKFLOW}@refs/tags/v2.1.0`)).toBe(true);
    expect(re.test(`${SIGNER_WORKFLOW}@refs/heads/main`)).toBe(false);
    expect(re.test(`${SIGNER_WORKFLOW}@refs/tags/v2.1.0-rc.1`)).toBe(false);
    expect(re.test(`https://github.com/evil/deploynow/.github/workflows/docker-publish.yml@refs/tags/v2.1.0`)).toBe(false);
  });

  it("another repository is only checked with DEPLOYNOW_IMAGE_SIGNER", () => {
    expect(signerFor("ghcr.io/me/deploynow", "2.1.0")).toBeNull();
    process.env.DEPLOYNOW_IMAGE_SIGNER = "^https://github.com/me/";
    expect(signerFor("ghcr.io/me/deploynow", "2.1.0")).toMatchObject({ identityRegexp: "^https://github.com/me/" });
  });

  it("finds the registry digest for the repository", () => {
    expect(repoDigestOf(pulled, OFFICIAL_REPO)).toBe(DIGEST);
    expect(repoDigestOf({ RepoDigests: [] }, OFFICIAL_REPO)).toBe("");
  });
});

describe("the release's digest list", () => {
  it("reads the line for the repository", async () => {
    const f = fetchWith(200, `${DIGEST}\nghcr.io/encorp-io/deploynow-agent@sha256:${"c".repeat(64)}\n`);
    expect(await releaseDigest("2.1.0", OFFICIAL_REPO, f)).toBe(DIGEST);
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe("https://github.com/encorp-io/deploynow/releases/download/v2.1.0/image-digests.txt");
  });

  it("null when the release has none or GitHub can't be reached", async () => {
    expect(await releaseDigest("2.1.0", OFFICIAL_REPO, fetchWith(404))).toBeNull();
    expect(await releaseDigest("2.1.0", OFFICIAL_REPO, vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe("verifyTarget", () => {
  const next = nextImageRef(`${OFFICIAL_REPO}:2.0.0`, "2.1.0")!;

  it("checks the signature of the pulled digest and the release's digest", async () => {
    const cosign = okCosign();
    const v = await verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(200, `${DIGEST}\n`) });
    expect(v).toMatchObject({ digest: DIGEST, imageId: "sha256:img", signature: "verified", releaseDigest: "matched" });
    const args = cosign.mock.calls[0][1];
    expect(args.slice(0, 2)).toEqual(["verify", DIGEST]);
    expect(args).toContain(`${SIGNER_WORKFLOW}@refs/tags/v2.1.0`);
    expect(args).toContain("--certificate-identity");
  });

  it("refuses an image the release doesn't list", async () => {
    const other = `${OFFICIAL_REPO}@sha256:${"d".repeat(64)}`;
    const cosign = okCosign();
    await expect(verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(200, `${other}\n`) })).rejects.toThrow(/lists sha256:d/);
    await expect(verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(200, "nothing here\n") })).rejects.toThrow(/no digest for it/);
    expect(cosign).not.toHaveBeenCalled();
  });

  it("refuses an unsigned image, or a signature from someone else", async () => {
    const cosign = vi.fn<CosignRunner>(async () => ({ code: 1, output: "Error: no matching signatures: none of the expected identities matched" }));
    await expect(verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(404) })).rejects.toThrow(/no valid signature.*no matching signatures/);
  });

  it("refuses when cosign can't run", async () => {
    const cosign = vi.fn<CosignRunner>(async () => { throw new Error("pull access denied"); });
    await expect(verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(404) })).rejects.toThrow(/Couldn't run cosign/);
  });

  it("says cosign couldn't run when the host refused to exec it, not that the image is unsigned", async () => {
    const cosign = vi.fn<CosignRunner>(async () => ({ code: 255, output: "exec /ko-app/cosign: operation not permitted" }));
    const err = await verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign, fetchImpl: fetchWith(404) }).then(() => new Error("resolved"), (e: Error) => e);
    expect(err.message).toMatch(/Couldn't run cosign on this host/);
    expect(err.message).not.toMatch(/no valid signature/);
  });

  it("refuses an image without a registry digest", async () => {
    await expect(verifyTarget(docker, OFFICIAL_REPO, next, { Id: "sha256:img", RepoDigests: [] }, { cosign: okCosign() })).rejects.toThrow(/registry digest/);
  });

  it("edge is checked against main, without a release", async () => {
    const cosign = okCosign();
    const f = fetchWith(200, "");
    const edge = nextImageRef(`${OFFICIAL_REPO}:2.0.0`, "2.1.0", "edge")!;
    expect(await verifyTarget(docker, OFFICIAL_REPO, edge, pulled, { cosign, fetchImpl: f })).toMatchObject({ signature: "verified", releaseDigest: "skipped" });
    expect(cosign.mock.calls[0][1]).toContain(`${SIGNER_WORKFLOW}@refs/heads/main`);
    expect(f).not.toHaveBeenCalled();
  });

  it("skips when turned off or for someone else's image", async () => {
    const cosign = okCosign();
    process.env.DEPLOYNOW_VERIFY_IMAGES = "off";
    expect(await verifyTarget(docker, OFFICIAL_REPO, next, pulled, { cosign })).toMatchObject({ signature: "skipped", note: expect.stringMatching(/off/) });
    delete process.env.DEPLOYNOW_VERIFY_IMAGES;
    const mine = nextImageRef("ghcr.io/me/deploynow:2.0.0", "2.1.0")!;
    expect(await verifyTarget(docker, "ghcr.io/me/deploynow", mine, pulled, { cosign })).toMatchObject({ signature: "skipped", note: expect.stringMatching(/official/) });
    expect(cosign).not.toHaveBeenCalled();
  });
});

describe("running cosign", () => {
  /** A Docker that refuses to exec under the hardening options listed in `deny`. */
  function fakeDocker(deny: (h: { SecurityOpt?: string[]; CapDrop?: string[] }) => boolean) {
    const created: Array<{ SecurityOpt?: string[]; CapDrop?: string[] }> = [];
    const d = {
      getImage: () => ({ inspect: async () => ({}) }),
      createContainer: async (opts: { HostConfig: { SecurityOpt?: string[]; CapDrop?: string[] } }) => {
        created.push({ SecurityOpt: opts.HostConfig.SecurityOpt, CapDrop: opts.HostConfig.CapDrop });
        const denied = deny(opts.HostConfig);
        return {
          start: async () => {},
          wait: async () => ({ StatusCode: denied ? 255 : 0 }),
          logs: async () => Buffer.from(denied ? "exec /ko-app/cosign: operation not permitted" : "Verification for x -- The cosign claims were validated"),
          remove: async () => {},
        };
      },
    };
    return { docker: d as unknown as Docker, created };
  }

  it("uses all the hardening where the host allows it", async () => {
    const { docker: d, created } = fakeDocker(() => false);
    expect(await runCosign(d, ["verify", DIGEST])).toMatchObject({ code: 0 });
    expect(created).toEqual([{ CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"] }]);
  });

  it("runs again without no-new-privileges where the host can't exec under it (snap Docker)", async () => {
    const { docker: d, created } = fakeDocker((h) => !!h.SecurityOpt?.length);
    expect(await runCosign(d, ["verify", DIGEST])).toMatchObject({ code: 0 });
    expect(created).toHaveLength(2);
    expect(created[1]).toEqual({ CapDrop: ["ALL"], SecurityOpt: undefined });
  });

  it("doesn't retry a real verdict", async () => {
    const created: unknown[] = [];
    const d = {
      getImage: () => ({ inspect: async () => ({}) }),
      createContainer: async () => {
        created.push(1);
        return { start: async () => {}, wait: async () => ({ StatusCode: 1 }), logs: async () => Buffer.from("Error: no matching signatures"), remove: async () => {} };
      },
    } as unknown as Docker;
    expect(await runCosign(d, ["verify", DIGEST])).toMatchObject({ code: 1 });
    expect(created).toHaveLength(1);
  });

  it("tells an exec refusal from cosign's own errors", () => {
    expect(cosignExecDenied("exec /ko-app/cosign: operation not permitted")).toBe(true);
    expect(cosignExecDenied("Error: no matching signatures: none of the expected identities matched")).toBe(false);
  });
});
