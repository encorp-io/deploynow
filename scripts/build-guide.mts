/**
 * Build everything that comes from docs/guide/*.md, the one source of truth for
 * DeployNow's guide and its AI instructions:
 *
 *   src/lib/guide/content.generated.ts   the in-app guide, MCP prompt, tool and resources
 *   skills/deploynow-ready/SKILL.md      the skill (also site/downloads/deploynow-ready.{md,zip})
 *   .claude-plugin/marketplace.json      this repository as a Claude Code marketplace
 *   plugins/deploynow/                   the public Claude Code plugin (reads DEPLOYNOW_URL)
 *   plugins/deploynow-codex/             the public Codex bundle
 *   site/downloads/deploynow-*.zip       the same, for the website
 *
 * Run after editing the guide:  npm run guide
 * Check only (CI):              npm run guide:check
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOutputs } from "./guide-outputs.mts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const stale: string[] = [];

for (const out of buildOutputs(root)) {
  const target = path.join(root, out.path);
  const want = typeof out.content === "string" ? Buffer.from(out.content) : Buffer.from(out.content);
  const have = fs.existsSync(target) ? fs.readFileSync(target) : null;
  if (have && have.equals(want)) continue;
  stale.push(out.path);
  if (!check) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, want);
  }
}

if (check && stale.length) {
  console.error(`Out of date (run npm run guide):\n  ${stale.join("\n  ")}`);
  process.exit(1);
}
console.log(stale.length ? `${check ? "Stale" : "Wrote"}: ${stale.join(", ")}` : "Guide outputs are up to date");
