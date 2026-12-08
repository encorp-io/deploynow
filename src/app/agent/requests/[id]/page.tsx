"use client";

/**
 * Where a person answers an AI connection: types secret values (the agent never
 * sees them), adds a registry token, or confirms a step such as a first deploy.
 */
import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bot, Check, Copy, KeyRound, ShieldAlert, Sparkles, X } from "lucide-react";
import { useApi } from "@/components/AppShell";
import { Badge, Button, Card, ErrorText, Field, Input, PageHeader, PageSkeleton, timeAgo } from "@/components/ui";

interface Key {
  key: string;
  hint?: string;
  generate?: string;
  filled: boolean;
  currentKind: string | null;
}

interface RequestView {
  id: string;
  kind: "env_secrets" | "registry_login" | "confirm";
  status: string;
  action: string;
  message: string;
  connectionName: string;
  requestedBy: string;
  createdAt: string;
  expiresAt: string;
  completedAt: string | null;
  completedByEmail: string;
  canAnswer: boolean;
  project: { id: string; name: string } | null;
  app: { id: string; name: string; environment: string } | null;
  keys?: Key[];
  registry?: string;
  scope?: string;
  purpose?: string;
  summary?: string;
  result?: Record<string, unknown>;
}

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "muted" | "accent"> = { pending: "accent", completed: "success", rejected: "muted", expired: "muted", failed: "danger", processing: "warning" };

const GENERATE_LABEL: Record<string, string> = { "base64-32": "32 random bytes, base64", "hex-24": "24 random bytes, hex", uuid: "a random UUID" };

const TITLES: Record<string, string> = {
  env_secrets: "Enter secrets",
  registry_login: "Add a registry login",
  first_deploy: "Confirm the first deploy",
  remove_domain: "Confirm removing a domain",
  delete_backup_policy: "Confirm removing a backup policy",
};

function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="secondary"
      onClick={() => {
        navigator.clipboard?.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {done ? "Copied" : "Copy"}
    </Button>
  );
}

export default function AgentRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const api = useApi();
  const [req, setReq] = useState<RequestView | null>(null);
  const [error, setError] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [login, setLogin] = useState({ name: "", username: "", token: "", namespace: "" });
  const [busy, setBusy] = useState<"" | "submit" | "reject">("");
  const [generated, setGenerated] = useState<{ key: string; value: string }[]>([]);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    const res = await api<RequestView>(`/api/agent/requests/${id}`);
    if (res.ok) setReq(res.data as RequestView);
    else setError(res.data.error ?? "Request not found");
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  async function submit(body: Record<string, unknown>, which: "submit" | "reject" = "submit") {
    setBusy(which);
    setError("");
    const res = await api<{ generated?: { key: string; value: string }[]; test?: { ok: boolean; message: string } }>(`/api/agent/requests/${id}`, { method: "POST", body });
    setBusy("");
    if (!res.ok) return setError(res.data.error ?? "Something went wrong");
    if (res.data.generated?.length) setGenerated(res.data.generated);
    if (res.data.test) setTest(res.data.test);
    setValues({});
    setLogin({ name: "", username: "", token: "", namespace: "" });
    load();
  }

  if (!req) return error ? <ErrorText>{error}</ErrorText> : <PageSkeleton />;
  const pending = req.status === "pending";
  const title = TITLES[req.kind === "confirm" ? req.action : req.kind] ?? "Request";
  const where = [req.project?.name, req.app ? `${req.app.name} (${req.app.environment})` : ""].filter(Boolean).join(" / ");

  return (
    <div className="max-w-2xl">
      <PageHeader
        crumbs={[...(req.project ? [{ label: req.project.name, href: `/projects/${req.project.id}` }] : []), { label: "What the agent did", href: req.project ? `/projects/${req.project.id}/agent` : undefined }, { label: title }]}
        title={title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[req.status] ?? "muted"}>{req.status}</Badge>
            <span>
              Asked by {req.connectionName} for {req.requestedBy} {timeAgo(req.createdAt)}
              {where ? ` · ${where}` : ""}
            </span>
          </span>
        }
      />

      <div className="space-y-4">
        <div className="flex gap-2 text-xs text-text-secondary bg-bg-secondary border border-border rounded-xl p-3">
          <Bot className="w-4 h-4 text-accent shrink-0 mt-0.5" />
          <p>
            An AI connection asked for this. It never sees what you type here: values are stored encrypted in DeployNow and the agent only learns that the step is done.
            {req.message && (
              <>
                {" "}Its note: <span className="text-text-primary whitespace-pre-wrap">&ldquo;{req.message}&rdquo;</span>
              </>
            )}
          </p>
        </div>

        {generated.length > 0 && (
          <Card className="p-5 space-y-3 border-warning/40">
            <h2 className="text-sm font-semibold text-text-primary flex items-center gap-2"><Sparkles className="w-4 h-4 text-warning" /> Generated values: copy them now</h2>
            <p className="text-xs text-text-muted">DeployNow made these and saved them encrypted. They are shown only this once; keep a copy somewhere safe if you will need them outside this server (e.g. an encryption key).</p>
            {generated.map((g) => (
              <Field key={g.key} label={g.key}>
                <div className="flex gap-2">
                  <Input readOnly value={g.value} className="font-mono" onFocus={(e) => e.target.select()} />
                  <CopyButton value={g.value} />
                </div>
              </Field>
            ))}
          </Card>
        )}

        {req.kind === "env_secrets" && req.keys && (
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-text-primary flex items-center gap-2"><KeyRound className="w-4 h-4 text-accent" /> Secrets for {req.app?.name}</h2>
            {req.keys.map((k) => (
              <Field
                key={k.key}
                label={k.key}
                hint={
                  <>
                    {k.hint && <span className="block">{k.hint}</span>}
                    {k.generate ? <span className="block">DeployNow generates {GENERATE_LABEL[k.generate] ?? "it"} and shows it to you once.</span> : null}
                    {k.filled ? <span className="block">Already set{pending && !k.generate ? "; leave empty to keep it" : ""}.</span> : null}
                    {k.currentKind === "plain" ? <span className="block text-warning">Now a plain variable: it becomes a secret.</span> : null}
                  </>
                }
              >
                {k.generate ? (
                  <Input readOnly value={k.filled ? "set (kept)" : "generated when you save"} className="font-mono text-text-muted" />
                ) : (
                  <Input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!pending || !req.canAnswer}
                    value={values[k.key] ?? ""}
                    placeholder={k.filled ? "••••••••" : ""}
                    onChange={(e) => setValues({ ...values, [k.key]: e.target.value })}
                    className="font-mono"
                  />
                )}
              </Field>
            ))}
            <ErrorText>{error}</ErrorText>
            {pending && req.canAnswer && (
              <div className="flex justify-end">
                <Button onClick={() => submit({ values })} loading={busy === "submit"}>Save secrets</Button>
              </div>
            )}
          </Card>
        )}

        {req.kind === "registry_login" && (
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-text-primary flex items-center gap-2"><KeyRound className="w-4 h-4 text-accent" /> {req.registry}</h2>
            <p className="text-sm text-text-secondary">
              {req.scope === "shared" ? (req.project ? `A shared login for the apps of ${req.project.name}.` : "A shared login every project can use.") : "Your personal login: only apps you set up can use it."}
              {req.purpose ? ` Needed to ${req.purpose.replace(/^to /i, "")}.` : ""}
              {req.registry === "ghcr.io" ? " For GitHub, use a token with read:packages (a fine-grained or classic personal access token)." : ""}
            </p>
            {pending && req.canAnswer ? (
              <>
                <Field label="Name" hint="Optional; how the login shows in DeployNow"><Input value={login.name} onChange={(e) => setLogin({ ...login, name: e.target.value })} placeholder={`${req.registry} (${req.project?.name ?? req.scope})`} /></Field>
                <Field label="User name"><Input value={login.username} autoComplete="off" onChange={(e) => setLogin({ ...login, username: e.target.value })} /></Field>
                <Field label="Token or password"><Input type="password" autoComplete="off" value={login.token} onChange={(e) => setLogin({ ...login, token: e.target.value })} className="font-mono" /></Field>
                <ErrorText>{error}</ErrorText>
                <div className="flex justify-end">
                  <Button onClick={() => submit(login)} loading={busy === "submit"} disabled={!login.username || !login.token}>Add login</Button>
                </div>
              </>
            ) : (
              <ErrorText>{error}</ErrorText>
            )}
            {test && <p className={`text-xs ${test.ok ? "text-success" : "text-warning"}`}>Test: {test.message}</p>}
          </Card>
        )}

        {req.kind === "confirm" && (
          <Card className="p-5 space-y-4">
            <div className="flex gap-2">
              <ShieldAlert className="w-5 h-5 text-warning shrink-0" />
              <p className="text-sm text-text-primary">{req.summary}</p>
            </div>
            {req.action === "first_deploy" && (
              <p className="text-xs text-text-muted">The app goes live with its domains for the first time. Check its variables and domains on the app page first if you want.</p>
            )}
            <ErrorText>{error}</ErrorText>
            {pending && req.canAnswer && (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => submit({ decision: "reject" }, "reject")} loading={busy === "reject"} disabled={!!busy}><X className="w-4 h-4" /> Reject</Button>
                <Button variant={req.action === "first_deploy" ? "primary" : "danger-solid"} onClick={() => submit({ decision: "confirm" })} loading={busy === "submit"} disabled={!!busy}><Check className="w-4 h-4" /> Confirm</Button>
              </div>
            )}
            {req.status === "completed" && req.action === "first_deploy" && req.app && (
              <Link href={`/apps/${req.app.id}`} className="text-sm text-accent hover:text-accent-hover">Follow the deploy on the app page</Link>
            )}
            {req.status === "failed" && typeof req.result?.error === "string" && <ErrorText>{req.result.error}</ErrorText>}
          </Card>
        )}

        {pending && !req.canAnswer && <p className="text-sm text-text-secondary">Waiting for someone who may do this in {req.project?.name ?? "DeployNow"} to answer.</p>}
        {!pending && (
          <p className="text-xs text-text-muted">
            {req.status === "expired" ? `Expired ${timeAgo(req.expiresAt)}. The agent can ask again.` : `${req.status[0].toUpperCase()}${req.status.slice(1)}${req.completedByEmail ? ` by ${req.completedByEmail}` : ""}${req.completedAt ? ` ${timeAgo(req.completedAt)}` : ""}.`}
          </p>
        )}
        {pending && <p className="text-xs text-text-muted">Open until {new Date(req.expiresAt).toLocaleString()}.</p>}
      </div>
    </div>
  );
}
