"use client";

/** "What the agent did": AI connections' tool calls in this project, and what they asked people for. */
import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bot, ChevronRight } from "lucide-react";
import { useApi } from "@/components/AppShell";
import { Badge, Card, EmptyState, ErrorText, PageHeader, PageSkeleton, timeAgo } from "@/components/ui";

interface Event {
  id: string;
  at: string;
  action: string;
  tool: string;
  actorEmail: string;
  via: string;
  outcome: string;
  message: string;
  details: string;
}
interface Req {
  id: string;
  kind: string;
  action: string;
  status: string;
  connectionName: string;
  what: string;
  createdAt: string;
  completedByEmail: string;
}
interface Data {
  project: { id: string; name: string };
  events: Event[];
  requests: Req[];
}

const TONE: Record<string, "success" | "warning" | "danger" | "muted" | "accent"> = { pending: "accent", completed: "success", failed: "danger", rejected: "muted", expired: "muted", processing: "warning" };

function Details({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  let pretty = text;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 1);
  } catch {
    /* plain text */
  }
  return (
    <div className="mt-1">
      <button type="button" className="text-xs text-text-muted hover:text-text-primary inline-flex items-center gap-1" onClick={() => setOpen(!open)}>
        <ChevronRight className={`w-3 h-3 transition-transform ${open ? "rotate-90" : ""}`} /> Input and result
      </button>
      {open && <pre className="mt-1 text-[11px] leading-snug font-mono text-text-secondary bg-bg-secondary border border-border rounded-lg p-2 overflow-x-auto whitespace-pre-wrap break-all">{pretty}</pre>}
    </div>
  );
}

export default function ProjectAgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const api = useApi();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await api<Data>(`/api/projects/${id}/agent`);
    if (res.ok) setData(res.data as Data);
    else setError(res.data.error ?? "Couldn't load");
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  if (!data) return error ? <ErrorText>{error}</ErrorText> : <PageSkeleton />;
  const pending = data.requests.filter((r) => r.status === "pending");

  return (
    <div>
      <PageHeader
        crumbs={[{ label: "Projects", href: "/projects" }, { label: data.project.name, href: `/projects/${id}` }, { label: "What the agent did" }]}
        title="What the agent did"
        subtitle="Every call an AI connection made in this project, with its input (never secret values) and result, and what it asked people to do."
      />

      {pending.length > 0 && (
        <Card className="p-5 mb-6 border-accent/40">
          <h2 className="text-sm font-semibold text-text-primary mb-3">Waiting for you</h2>
          <div className="divide-y divide-border">
            {pending.map((r) => (
              <Link key={r.id} href={`/agent/requests/${r.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-accent">
                <span className="min-w-0 truncate">{r.what}</span>
                <span className="text-xs text-text-muted shrink-0">{r.connectionName} · {timeAgo(r.createdAt)}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {data.requests.length > pending.length && (
        <Card className="p-5 mb-6">
          <h2 className="text-sm font-semibold text-text-primary mb-3">Requests to people</h2>
          <div className="divide-y divide-border">
            {data.requests.filter((r) => r.status !== "pending").map((r) => (
              <Link key={r.id} href={`/agent/requests/${r.id}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate text-text-primary">{r.what}</span>
                <span className="flex items-center gap-2 shrink-0 text-xs text-text-muted">
                  <Badge tone={TONE[r.status] ?? "muted"}>{r.status}</Badge>
                  {r.completedByEmail ? `by ${r.completedByEmail} · ` : ""}{timeAgo(r.createdAt)}
                </span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {data.events.length === 0 ? (
        <EmptyState icon={Bot} title="No agent activity yet">
          When Claude, ChatGPT or another app connected over MCP works in this project, each call shows up here.
        </EmptyState>
      ) : (
        <Card className="divide-y divide-border">
          {data.events.map((e) => (
            <div key={e.id} className="p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {e.tool ? <code className="font-mono text-text-primary">{e.tool}</code> : <span className="text-text-primary">{e.action.replace(/^agent\./, "").replace(/_/g, " ")}</span>}
                <Badge tone={e.outcome === "success" ? "success" : "danger"}>{e.outcome === "success" ? "ok" : "failed"}</Badge>
                <span className="text-xs text-text-muted">{e.via.replace(/^mcp:/, "") || "DeployNow"} · {e.actorEmail} · {timeAgo(e.at)}</span>
              </div>
              {e.outcome !== "success" || !e.tool ? <p className="text-xs text-text-secondary mt-1 break-words">{e.message}</p> : null}
              <Details text={e.details} />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
