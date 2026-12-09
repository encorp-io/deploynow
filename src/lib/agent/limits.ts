/**
 * Limits on what one AI connection can set up, so an agent can't fill a server:
 *
 *   MCP_MAX_APPS_PER_DAY   new apps per connection in 24 hours (default 5, 0 = no limit)
 *   MCP_LOW_MEMORY_MB      create_app warns when the endpoint has less free memory (default 1024)
 */
import type { Endpoint } from "@prisma/client";
import { prisma } from "../prisma";

function envInt(name: string, dflt: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return dflt;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : dflt;
}

export const maxAppsPerDay = () => envInt("MCP_MAX_APPS_PER_DAY", 5);
export const lowMemoryMb = () => envInt("MCP_LOW_MEMORY_MB", 1024);

export function createdVia(connectionId: string): string {
  return `mcp:${connectionId}`;
}

/** An error message when the connection has made its share of apps today, else null. */
export async function appLimitError(connectionId: string, now = Date.now()): Promise<string | null> {
  const max = maxAppsPerDay();
  if (!max) return null;
  const made = await prisma.application.count({ where: { createdVia: createdVia(connectionId), createdAt: { gt: new Date(now - 24 * 3600_000) } } });
  return made >= max ? `This connection already created ${made} apps in the last 24 hours (the limit is ${max}, MCP_MAX_APPS_PER_DAY). Ask the person to create more in DeployNow or raise the limit.` : null;
}

/** A warning when the endpoint is short of memory, from its latest host metrics. */
export function lowMemoryWarning(endpoint: Pick<Endpoint, "name" | "hostMetrics" | "hostMetricsAt">): string | null {
  if (!endpoint.hostMetrics) return null;
  let m: { memAvailable?: number; memTotal?: number };
  try {
    m = JSON.parse(endpoint.hostMetrics);
  } catch {
    return null;
  }
  if (typeof m.memAvailable !== "number" || !m.memTotal) return null;
  const freeMb = Math.round(m.memAvailable / 1024 / 1024);
  const limit = lowMemoryMb();
  if (freeMb >= limit) return null;
  return `${endpoint.name} has only about ${freeMb} MB of ${Math.round(m.memTotal / 1024 / 1024)} MB memory free; another app may not fit`;
}
