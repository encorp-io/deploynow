/**
 * GET /api/guide: this server's addresses for the guide pages (the AI
 * instructions, plugin downloads and connector setup fill them in).
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/apiAuth";
import { issuerUrl, mcpEnabled, mcpResourceUrl } from "@/lib/oauth/config";

export async function GET(request: Request) {
  const gate = await requireUser();
  if (!gate.ok) return gate.response;
  return NextResponse.json({ url: issuerUrl(request), mcpUrl: mcpResourceUrl(request), mcpEnabled: mcpEnabled() });
}
