"use client";

/**
 * Pieces of the in-app guide: topic icons, the "Prepare an app with AI" panel
 * (MCP connector, Claude Code plugin, Codex bundle, copy the instructions) and
 * small "learn more" links for other pages.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Activity,
  BookOpen,
  Bot,
  Compass,
  Database,
  Download,
  Globe,
  KeyRound,
  PackageCheck,
  RefreshCw,
  Rocket,
  Sparkles,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { useApi } from "./AppShell";
import { CopyButton } from "./Markdown";
import { GUIDE_TOPICS } from "@/lib/guide/content.generated";
import { prepareInstructions } from "@/lib/guide/pack";

const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  compass: Compass,
  database: Database,
  globe: Globe,
  "key-round": KeyRound,
  "package-check": PackageCheck,
  "refresh-cw": RefreshCw,
  rocket: Rocket,
  sparkles: Sparkles,
};

export function topicIcon(name: string): LucideIcon {
  return ICONS[name] ?? BookOpen;
}

export interface GuideInfo {
  url: string;
  mcpUrl: string;
  mcpEnabled: boolean;
}

/** This server's public address and MCP endpoint, as the server sees them. */
export function useGuideInfo(): GuideInfo | null {
  const api = useApi();
  const [info, setInfo] = useState<GuideInfo | null>(null);
  useEffect(() => {
    api<GuideInfo>("/api/guide").then((r) => {
      if (r.ok) setInfo(r.data);
    });
  }, [api]);
  return info;
}

/** The address the guide text should show: the server's, or a placeholder until it is known (the same on server and client, so hydration matches). */
export function guideUrl(info: GuideInfo | null): string | null {
  return info?.url ?? null;
}

const SAY = "Prepare this app for deploy in DeployNow";

/** "Prepare an app with AI": three ways to hand DeployNow's requirements to an assistant. */
export function PrepareWithAi({ info }: { info: GuideInfo | null }) {
  const url = guideUrl(info);
  const instructions = prepareInstructions(GUIDE_TOPICS, url);
  const mcpOff = info ? !info.mcpEnabled : false;
  return (
    <section aria-labelledby="ai-prep" className="dn-surface border border-border rounded-2xl overflow-hidden">
      <div className="px-6 pt-5 pb-4 border-b border-border bg-gradient-to-r from-accent/[0.09] to-transparent">
        <h2 id="ai-prep" className="flex items-center gap-2 font-semibold text-text-primary">
          <Sparkles className="w-4 h-4 text-accent" /> Prepare an app with AI
        </h2>
        <p className="text-sm text-text-secondary mt-1">
          Your assistant gets the same requirements as <Link href="/guide/prepare-app" className="text-accent hover:underline">Make an app deployable</Link> and adds the Dockerfile, CI image build, compose file, <code className="dn-md-code">.env.example</code> and health check to your repository. Then just say:
        </p>
        <div className="mt-3 inline-flex items-center gap-2 rounded-xl border border-border bg-bg-card px-3 py-2 text-sm text-text-primary max-w-full">
          <span className="truncate">&ldquo;{SAY}&rdquo;</span>
          <CopyButton text={SAY} />
        </div>
      </div>
      <div className="grid md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-border">
        <div className="p-5 space-y-3 min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Bot className="w-4 h-4 text-accent" /> Claude or ChatGPT</p>
          <p className="text-xs text-text-muted">
            Add DeployNow as a custom connector. The assistant can then read these instructions (the <code className="dn-md-code">prepare_app_for_deploynow</code> prompt and tool) and deploy for you.
          </p>
          {mcpOff ? (
            <p className="text-xs text-warning">AI connectors are turned off on this server (DEPLOYNOW_MCP=off).</p>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-bg-secondary pl-2.5 pr-1 py-1">
              <code className="flex-1 min-w-0 truncate font-mono text-xs text-text-primary">{info?.mcpUrl ?? "…"}</code>
              {info && <CopyButton text={info.mcpUrl} />}
            </div>
          )}
          <Link href="/account#ai-connections" className="inline-block text-xs text-accent hover:underline">Manage AI connections →</Link>
        </div>
        <div className="p-5 space-y-3 min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Terminal className="w-4 h-4 text-accent" /> Coding agents</p>
          <p className="text-xs text-text-muted">
            A plugin with the <code className="dn-md-code">deploynow-ready</code> skill, <code className="dn-md-code">/deploynow:prepare</code> and <code className="dn-md-code">/deploynow:deploy</code>, and this server&apos;s connector already set up.
          </p>
          <div className="flex flex-wrap gap-2">
            <a href="/api/guide/plugin/claude" download className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[10px] text-sm font-medium dn-btn-primary text-white">
              <Download className="w-4 h-4" /> Claude Code
            </a>
            <a href="/api/guide/plugin/codex" download className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[10px] text-sm font-medium bg-bg-card border border-border hover:border-border-bright text-text-primary">
              <Download className="w-4 h-4" /> OpenAI Codex
            </a>
          </div>
          <p className="text-xs text-text-muted">Install steps are in the README inside each zip.</p>
        </div>
        <div className="p-5 space-y-3 min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Sparkles className="w-4 h-4 text-accent" /> Any other assistant</p>
          <p className="text-xs text-text-muted">Copy the full instructions and paste them into Cursor, Copilot, Gemini or any chat, together with your request.</p>
          <CopyButton text={instructions} label="Copy instructions" className="!text-sm !px-3 !py-1.5" />
          <p className="text-xs text-text-muted">{Math.round(instructions.length / 1000)}k characters of Markdown.</p>
        </div>
      </div>
    </section>
  );
}
