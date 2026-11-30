/**
 * GET /api/guide/plugin/claude | codex: the DeployNow plugin for Claude Code, or
 * the bundle for OpenAI Codex, as a zip with this server's address filled in.
 * Built from the same guide text as the in-app pages and the MCP prompt.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/apiAuth";
import { issuerUrl, mcpEnabled } from "@/lib/oauth/config";
import { GUIDE_TOPICS } from "@/lib/guide";
import { downloadFiles, PLUGIN_NAME, type PluginTarget } from "@/lib/guide/pack";
import { zip } from "@/lib/guide/zip";
import { VERSION } from "@/lib/version";

const NAMES: Record<PluginTarget, string> = { claude: `${PLUGIN_NAME}-claude-plugin`, codex: `${PLUGIN_NAME}-codex` };

export async function GET(request: Request, { params }: { params: Promise<{ target: string }> }) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  const { target } = await params;
  if (target !== "claude" && target !== "codex") return NextResponse.json({ error: "Unknown plugin" }, { status: 404 });
  const files = downloadFiles(target, GUIDE_TOPICS, { version: VERSION, url: issuerUrl(request), mcp: mcpEnabled() });
  const body = zip(files, NAMES[target]);
  return new NextResponse(Buffer.from(body), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${NAMES[target]}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
