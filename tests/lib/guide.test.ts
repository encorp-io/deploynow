/**
 * The guide (docs/guide/*.md): generated files stay in sync, the AI
 * instructions get this server's address, the MCP server offers them as a
 * prompt, tools and resources, and the plugin zips are valid.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import zlib from "zlib";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}), clientIp: () => "127.0.0.1" }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { buildOutputs, readTopics } from "../../scripts/guide-outputs.mts";
import { GUIDE_TOPICS } from "@/lib/guide/content.generated";
import { downloadFiles, headingId, parseGuideFile, pluginFiles, prepareInstructions, renderGuide, skillMarkdown } from "@/lib/guide/pack";
import { zip } from "@/lib/guide/zip";
import { parseMarkdown } from "@/components/Markdown";
import { handleRpc } from "@/lib/mcp/server";
import type { CurrentUser } from "@/lib/apiAuth";

const ROOT = path.resolve(__dirname, "../..");
const URL_ = "https://dn.example.org";

/** Read a zip back with nothing but zlib: name → text. */
function unzip(buf: Uint8Array): Map<string, string> {
  const b = Buffer.from(buf);
  const out = new Map<string, string>();
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = b.readUInt32LE(end + 16);
  const count = b.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    expect(b.readUInt32LE(p)).toBe(0x02014b50);
    const size = b.readUInt32LE(p + 20);
    const nameLen = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const lnameLen = b.readUInt16LE(local + 26);
    const data = zlib.inflateRawSync(b.subarray(local + 30 + lnameLen, local + 30 + lnameLen + size));
    expect(zlib.crc32(data) >>> 0).toBe(b.readUInt32LE(p + 16));
    out.set(name, data.toString("utf8"));
    p += 46 + nameLen;
  }
  return out;
}

describe("guide sources", () => {
  it("generated files match docs/guide (run npm run guide)", () => {
    const stale = buildOutputs(ROOT).filter((o) => {
      const file = path.join(ROOT, o.path);
      return !fs.existsSync(file) || !fs.readFileSync(file).equals(Buffer.from(o.content));
    });
    expect(stale.map((o) => o.path)).toEqual([]);
  });

  it("every topic has a title, summary and icon, and links only to topics that exist", () => {
    const topics = readTopics(ROOT);
    expect(topics.map((t) => t.slug)).toEqual(GUIDE_TOPICS.map((t) => t.slug));
    const slugs = new Set(topics.map((t) => t.slug));
    for (const t of topics) {
      expect(t.title && t.summary && t.icon).toBeTruthy();
      for (const m of t.markdown.matchAll(/\]\(\/guide\/([a-z0-9-]+)(?:#([a-z0-9-]+))?\)/g)) {
        expect(slugs.has(m[1]), `${t.slug} links to /guide/${m[1]}`).toBe(true);
        if (m[2]) {
          const target = topics.find((x) => x.slug === m[1])!;
          const ids = [...target.markdown.matchAll(/^#{2,4} (.+)$/gm)].map((h) => headingId(h[1]));
          expect(ids, `${t.slug} links to #${m[2]}`).toContain(m[2]);
        }
      }
    }
  });

  it("parses front matter and rejects a file without it", () => {
    expect(parseGuideFile("x", "---\ntitle: X\norder: 3\n---\nBody")).toMatchObject({ slug: "x", title: "X", order: 3, icon: "book-open", markdown: "Body\n" });
    expect(() => parseGuideFile("x", "# no front matter")).toThrow(/front matter/);
  });
});

describe("rendering", () => {
  it("fills in the server's address and rewrites guide links", () => {
    const md = "See [Domains](/guide/domains#rules) at {{DEPLOYNOW_URL}}/mcp";
    expect(renderGuide(md, { url: URL_ + "/", links: "app" })).toBe(`See [Domains](/guide/domains#rules) at ${URL_}/mcp`);
    expect(renderGuide(md, { url: URL_, links: "absolute" })).toContain(`](${URL_}/guide/domains#rules)`);
    expect(renderGuide(md, { links: "github" })).toBe(
      "See [Domains](https://github.com/encorp-io/deploynow/blob/main/docs/guide/domains.md#rules) at https://deploynow.example.com/mcp",
    );
  });

  it("prepare instructions carry the requirements, this server and the user's notes", () => {
    const text = prepareInstructions(GUIDE_TOPICS, URL_, "  monorepo: only apps/api  ");
    expect(text).toMatch(/^# Make an app deployable/);
    for (const must of ["HEALTHCHECK", "0.0.0.0", ".env.example", "named volumes", "docker-publish.yml", "DEPLOYNOW_COMPOSE_POLICY", "DEPLOY.md"]) expect(text).toContain(must);
    expect(text).toContain(`Set the secrets DEPLOYNOW_URL (${URL_})`);
    expect(text).not.toContain("{{DEPLOYNOW_URL}}");
    expect(text).toContain("## Notes from the user\n\nmonorepo: only apps/api");
  });

  it("the skill has valid front matter and no app-relative links", () => {
    const skill = skillMarkdown(GUIDE_TOPICS);
    expect(skill).toMatch(/^---\nname: deploynow-ready\ndescription: .*prepare this app for DeployNow.*\n---\n/);
    expect(skill).not.toMatch(/\]\(\/guide\//);
    expect(fs.readFileSync(path.join(ROOT, "skills/deploynow-ready/SKILL.md"), "utf8")).toBe(skill);
  });

  it("parses the Markdown the guide uses", () => {
    const blocks = parseMarkdown("## Title `x`\n\nPara\nline two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n1. one\n   - nested\n2. two\n\n```yaml\nk: v\n```\n\n> **Note:** hi");
    expect(blocks.map((b) => b.kind)).toEqual(["h", "p", "table", "list", "code", "quote"]);
    expect(blocks[1]).toEqual({ kind: "p", text: "Para line two" });
    expect(blocks[3]).toMatchObject({ ordered: true, items: [{ text: "one", children: ["nested"] }, { text: "two", children: [] }] });
    expect(blocks[4]).toEqual({ kind: "code", lang: "yaml", text: "k: v" });
    expect(headingId("Step 7: Health endpoint")).toBe("step-7-health-endpoint");
  });
});

describe("plugins", () => {
  it("the Claude Code download is its own marketplace with this server's connector", () => {
    const files = unzip(zip(downloadFiles("claude", GUIDE_TOPICS, { version: "v1.2.0", url: URL_ }), "deploynow-claude-plugin"));
    const market = JSON.parse(files.get("deploynow-claude-plugin/.claude-plugin/marketplace.json")!);
    expect(market.plugins[0]).toMatchObject({ name: "deploynow", source: "./plugins/deploynow", version: "1.2.0" });
    const plugin = JSON.parse(files.get("deploynow-claude-plugin/plugins/deploynow/.claude-plugin/plugin.json")!);
    expect(plugin).toMatchObject({ name: "deploynow", version: "1.2.0", license: "MIT" });
    expect(JSON.parse(files.get("deploynow-claude-plugin/plugins/deploynow/.mcp.json")!)).toEqual({ mcpServers: { deploynow: { type: "http", url: `${URL_}/mcp` } } });
    expect(files.get("deploynow-claude-plugin/plugins/deploynow/skills/deploynow-ready/SKILL.md")).toContain(`the DeployNow at ${URL_}`);
    expect(files.has("deploynow-claude-plugin/plugins/deploynow/commands/prepare.md")).toBe(true);
    expect(files.has("deploynow-claude-plugin/plugins/deploynow/commands/deploy.md")).toBe(true);
  });

  it("the public plugin reads DEPLOYNOW_URL, and no MCP is configured when connectors are off", () => {
    const pub = pluginFiles("claude", GUIDE_TOPICS, { version: "dev" });
    expect(pub.find((f) => f.path === ".mcp.json")!.content).toContain('"${DEPLOYNOW_URL}/mcp"');
    expect(JSON.parse(String(pub.find((f) => f.path === ".claude-plugin/plugin.json")!.content)).version).toBe("0.0.0-dev");
    const off = pluginFiles("claude", GUIDE_TOPICS, { version: "1.0.0", url: URL_, mcp: false });
    expect(off.find((f) => f.path === ".mcp.json")).toBeUndefined();
  });

  it("the Codex bundle has the skill, AGENTS.md and the MCP entry", () => {
    const files = new Map(pluginFiles("codex", GUIDE_TOPICS, { version: "1.1.0", url: URL_ }).map((f) => [f.path, String(f.content)]));
    expect(files.get("config.toml")).toContain(`[mcp_servers.deploynow]\nurl = "${URL_}/mcp"`);
    expect(files.get("AGENTS.md")).toMatch(/^## Deploying with DeployNow/);
    expect(files.get("README.md")).toContain(`codex mcp add deploynow --url ${URL_}/mcp`);
    expect(files.get("skills/deploynow-ready/SKILL.md")).toMatch(/^---\nname: deploynow-ready/);
  });

  it("zips are deterministic", () => {
    const a = zip([{ path: "b.txt", content: "b" }, { path: "a.txt", content: "a" }], "r");
    const b = zip([{ path: "a.txt", content: "a" }, { path: "b.txt", content: "b" }], "r");
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect([...unzip(a).entries()]).toEqual([["r/a.txt", "a"], ["r/b.txt", "b"]]);
  });
});

describe("MCP", () => {
  const viewer = { id: "u1", email: "v@example.com", role: "viewer", bindings: [], tokenId: "t1", oauth: { clientName: "Claude" } } as unknown as CurrentUser;
  const ctx = { request: new Request(`${URL_}/mcp`, { method: "POST" }), origin: URL_ };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rpc = async (method: string, params: Record<string, unknown> = {}): Promise<any> => handleRpc({ jsonrpc: "2.0", id: 1, method, params }, viewer, ctx);

  it("announces prompts and resources, and tells the assistant when to use them", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.capabilities).toMatchObject({ tools: {}, prompts: {}, resources: {} });
    expect(init.result.instructions).toContain("prepare_app_for_deploynow");
  });

  it("offers the prepare prompt with this server's address and the notes", async () => {
    const list = await rpc("prompts/list");
    expect(list.result.prompts.map((p: { name: string }) => p.name)).toEqual(["prepare_app_for_deploynow"]);
    const got = await rpc("prompts/get", { name: "prepare_app_for_deploynow", arguments: { notes: "Django + Celery" } });
    const text = got.result.messages[0].content.text as string;
    expect(got.result.messages[0].role).toBe("user");
    expect(text).toContain(`deployment with DeployNow (${URL_})`);
    expect(text).toContain("Django + Celery");
    expect(text).toContain("## Step 2: Dockerfile");
    expect((await rpc("prompts/get", { name: "nope" })).error.code).toBe(-32602);
  });

  it("lists and reads every guide page as a resource", async () => {
    const list = await rpc("resources/list");
    expect(list.result.resources).toHaveLength(GUIDE_TOPICS.length);
    expect(list.result.resources[0]).toMatchObject({ uri: "deploynow://guide/how-it-works", mimeType: "text/markdown" });
    const read = await rpc("resources/read", { uri: "deploynow://guide/domains" });
    expect(read.result.contents[0].text).toMatch(/^# Domains and HTTPS/);
    expect((await rpc("resources/read", { uri: "deploynow://guide/../etc" })).error.code).toBe(-32002);
    expect((await rpc("resources/templates/list")).result.resourceTemplates).toEqual([]);
  });

  it("viewers get the prepare and guide tools, answered as Markdown text", async () => {
    const tools = (await rpc("tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["prepare_app_for_deploynow", "get_guide"]));
    const prep = await rpc("tools/call", { name: "prepare_app_for_deploynow", arguments: {} });
    expect(prep.result.structuredContent).toBeUndefined();
    expect(prep.result.content[0].text).toMatch(/^# Make an app deployable/);
    expect(prep.result.content[0].text).toContain(`DEPLOYNOW_URL (${URL_})`);
    const index = await rpc("tools/call", { name: "get_guide", arguments: {} });
    expect(index.result.structuredContent.topics).toHaveLength(GUIDE_TOPICS.length);
    const page = await rpc("tools/call", { name: "get_guide", arguments: { topic: "updates" } });
    expect(page.result.content[0].text).toMatch(/^# Images, registries and updates/);
    const bad = await rpc("tools/call", { name: "get_guide", arguments: { topic: "nope" } });
    expect(bad.result.isError).toBe(true);
  });
});
