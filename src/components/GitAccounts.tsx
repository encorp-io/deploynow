"use client";

/**
 * Git accounts: shared ones (Settings), your own (Account), and which account
 * an app fetches its repository with (app settings). Kept apart from registry
 * logins: a token that pulls images often can't read code, and the other way round.
 */
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, GitBranch, Plus, Send, ShieldCheck, Trash2, UserRound, XCircle } from "lucide-react";
import { useApi } from "@/components/AppShell";
import { Badge, Button, Card, ErrorText, Field, IconButton, Input, Select } from "@/components/ui";
import { useConfirm } from "@/components/feedback";

const MASK = "••••••••";

export interface GitAccount {
  id: string;
  name: string;
  host: string;
  provider: "github" | "gitlab" | "bitbucket" | "other";
  username: string;
  token: string;
  ownerType: "shared" | "personal";
  mine: boolean;
  projectId: string | null;
  projectName: string | null;
  canManage: boolean;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string;
}

type Form = Partial<GitAccount>;

const PROVIDERS = {
  github: {
    label: "GitHub",
    host: "github.com",
    user: "",
    help: "A fine-grained token: Resource owner = the organization that owns the repositories, select the repositories, Repository permissions → Contents: Read-only (the organization may need to approve it). Or a classic token with the repo scope, authorized for SSO if the organization uses it. read:packages alone can't read code.",
  },
  gitlab: {
    label: "GitLab",
    host: "gitlab.com",
    user: "oauth2",
    help: "A personal, group or project access token with read_repository.",
  },
  bitbucket: {
    label: "Bitbucket",
    host: "bitbucket.org",
    user: "x-token-auth",
    help: "A repository or workspace access token with Repositories: Read (user name x-token-auth), or an app password with your user name.",
  },
  other: {
    label: "Other Git host",
    host: "",
    user: "",
    help: "Any Git server over https (Gitea, Forgejo, GitHub Enterprise, self-hosted GitLab). Read access to the repositories is enough.",
  },
} as const;

type ProviderKey = keyof typeof PROVIDERS;

function TestBadge({ a }: { a: GitAccount }) {
  if (a.lastTestOk === null) return null;
  return a.lastTestOk ? (
    <span className="inline-flex items-center gap-1 text-xs text-success" title={a.lastTestMessage}><CheckCircle2 className="w-3 h-3" /> Works</span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs text-danger" title={a.lastTestMessage}><XCircle className="w-3 h-3" /> Test failed</span>
  );
}

function AccountForm({ form, setForm, onSave, onCancel, busy, projects }: { form: Form; setForm: (f: Form) => void; onSave: () => void; onCancel: () => void; busy: boolean; projects?: { id: string; name: string }[] }) {
  const provider: ProviderKey = form.provider ?? "other";
  const p = PROVIDERS[provider];
  return (
    <div className="space-y-3 mt-4 pt-4 border-t border-border">
      {!form.id && (
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Git host">
          {(Object.keys(PROVIDERS) as ProviderKey[]).map((k) => (
            <Button
              key={k}
              type="button"
              role="radio"
              aria-checked={provider === k}
              variant={provider === k ? "primary" : "secondary"}
              onClick={() => {
                const suggested = !form.name || Object.values(PROVIDERS).some((x) => x.label === form.name);
                setForm({ ...form, provider: k, host: PROVIDERS[k].host, username: PROVIDERS[k].user, name: suggested ? (k === "other" ? "" : PROVIDERS[k].label) : form.name });
              }}
            >
              {PROVIDERS[k].label}
            </Button>
          ))}
        </div>
      )}
      <p className="text-xs text-text-muted">{p.help}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Name"><Input value={form.name ?? ""} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={provider === "other" ? "Company Git" : p.label} /></Field>
        <Field label="Host" hint={form.id ? "Changing the host needs the token again" : undefined}>
          <Input value={form.host ?? ""} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="git.example.com" disabled={!form.id && provider !== "other"} />
        </Field>
        <Field label="User name" hint="Leave empty for the host's usual token user name">
          <Input value={form.username ?? ""} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder={p.user || "x-access-token"} autoComplete="off" />
        </Field>
        <Field label="Access token" hint={form.id ? "Leave as is to keep the current one" : "Stored encrypted; never shown again"}>
          <Input type="password" value={form.token ?? ""} onFocus={() => form.token === MASK && setForm({ ...form, token: "" })} onChange={(e) => setForm({ ...form, token: e.target.value })} autoComplete="new-password" />
        </Field>
        {projects && !form.id && (
          <Field label="Used by" hint="Limit the account to one project's apps">
            <Select value={form.projectId ?? ""} onChange={(e) => setForm({ ...form, projectId: e.target.value || null })}>
              <option value="">Every project</option>
              {projects.map((pr) => <option key={pr.id} value={pr.id}>Only {pr.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="button" onClick={onSave} loading={busy}>{form.id ? "Save" : "Add account"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function GitAccountList({ ownerType }: { ownerType: "shared" | "personal" }) {
  const api = useApi();
  const confirm = useConfirm();
  const [rows, setRows] = useState<GitAccount[] | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [repo, setRepo] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [canAdd, setCanAdd] = useState(ownerType === "personal");

  const load = useCallback(async () => {
    const r = await api<GitAccount[]>("/api/git-accounts");
    if (!r.ok) return setError(r.data.error ?? "Could not load Git accounts");
    setRows((r.data as unknown as GitAccount[]).filter((x) => x.ownerType === ownerType));
  }, [api, ownerType]);
  useEffect(() => {
    load();
    if (ownerType === "shared") {
      api<{ id: string; name: string }[]>("/api/projects").then((r) => r.ok && setProjects(r.data as unknown as { id: string; name: string }[]));
      api<{ role: string }>("/api/account").then((r) => setCanAdd(r.ok && ["admin", "owner"].includes((r.data as unknown as { role: string }).role)));
    }
  }, [api, load, ownerType]);
  if (!rows) return error ? <ErrorText>{error}</ErrorText> : null;

  const test = async (id: string) => {
    setBusy(id);
    setMsg("");
    setError("");
    const r = await api<{ ok: boolean; message: string }>(`/api/git-accounts/${id}`, { method: "POST", body: repo.trim() ? { repo: repo.trim() } : {} });
    setBusy("");
    const d = r.data as { ok?: boolean; message?: string; error?: string };
    if (r.ok && d.ok) setMsg(d.message || "Works");
    else setError(d.message ?? d.error ?? "Test failed");
    load();
  };
  const save = async () => {
    if (!form) return;
    setBusy("save");
    setError("");
    setMsg("");
    const { provider, ...rest } = form;
    const body = { ...rest, ownerType, ...(provider && provider !== "other" && !form.id ? { host: PROVIDERS[provider].host } : {}) };
    const r = await api<GitAccount>(form.id ? `/api/git-accounts/${form.id}` : "/api/git-accounts", { method: form.id ? "PATCH" : "POST", body });
    setBusy("");
    if (!r.ok) return setError(r.data.error ?? "Could not save");
    const saved = r.data as unknown as GitAccount;
    setForm(null);
    await load();
    // Check it straight away, so a token without access shows up now and not at the next deploy
    if (!form.id || (form.token && form.token !== MASK)) test(saved.id);
  };
  const remove = async (row: GitAccount) => {
    if (!(await confirm({ title: `Remove ${row.name}?`, message: "Apps that fetch with it fall back to the other accounts for its host.", confirmLabel: "Remove" }))) return;
    const r = await api(`/api/git-accounts/${row.id}`, { method: "DELETE" });
    if (!r.ok) setError(r.data.error ?? "Could not remove it");
    load();
  };

  return (
    <>
      {rows.length === 0 && !form && (
        <p className="text-sm text-text-muted py-2">
          {ownerType === "personal" ? "You haven't added a Git account yet." : `No Git accounts yet. Public repositories still deploy without one.${canAdd ? "" : " Ask an admin to add one."}`}
        </p>
      )}
      {rows.length > 0 && (
        <Field label="Test with repository (optional)" hint="Test checks that the token can read this repository; without one, GitHub accounts check the token itself">
          <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/app" />
        </Field>
      )}
      <div className="divide-y divide-border">
        {rows.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="text-text-primary flex flex-wrap items-center gap-2">
                {a.name} <Badge tone="muted">{a.host}</Badge>
                {ownerType === "shared" && <Badge tone={a.projectId ? "accent" : "muted"}>{a.projectName ? `Only ${a.projectName}` : "Every project"}</Badge>}
                <TestBadge a={a} />
              </p>
              <p className="text-xs text-text-muted truncate" title={a.lastTestMessage}>{a.username}{a.lastTestMessage ? ` · ${a.lastTestMessage}` : ""}</p>
            </div>
            {a.canManage && (
              <div className="flex gap-1">
                <IconButton type="button" label={`Test ${a.name}`} onClick={() => test(a.id)} loading={busy === a.id}><Send className="w-4 h-4" /></IconButton>
                <Button type="button" variant="ghost" onClick={() => setForm({ ...a })}>Edit</Button>
                <IconButton type="button" label={`Remove ${a.name}`} onClick={() => remove(a)}><Trash2 className="w-4 h-4" /></IconButton>
              </div>
            )}
          </div>
        ))}
      </div>
      {form ? (
        <AccountForm form={form} setForm={setForm} onSave={save} onCancel={() => setForm(null)} busy={busy === "save"} projects={ownerType === "shared" ? projects : undefined} />
      ) : (
        canAdd && (
          <Button type="button" variant="secondary" className="mt-3" onClick={() => setForm({ provider: "github", host: "github.com", name: "GitHub", username: "" })}>
            <Plus className="w-4 h-4" /> {ownerType === "personal" ? "Add my Git account" : "Add Git account"}
          </Button>
        )
      )}
      {msg && <p className="text-xs text-success mt-2">{msg}</p>}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

/** Settings: shared Git accounts that belong to DeployNow rather than a person. */
export function SharedGitAccounts() {
  return (
    <section className="dn-surface border border-border rounded-2xl p-6">
      <h2 className="text-sm font-semibold text-text-primary mb-1 flex items-center gap-2"><GitBranch className="w-4 h-4" /> Git accounts</h2>
      <p className="text-xs text-text-muted mb-3">
        Tokens that read private repositories for Git apps, on GitHub, GitLab, Bitbucket or your own Git server. They&apos;re separate from registry logins: a token for pulling images usually can&apos;t read code.
        Apps use the account for their repository&apos;s host automatically; one limited to a project wins for that project&apos;s apps. A token is only ever sent to its own host.
      </p>
      <GitAccountList ownerType="shared" />
    </section>
  );
}

/** Account: your own Git accounts. Only apps you pick them for use them. */
export function PersonalGitAccounts() {
  return (
    <Card className="p-6">
      <h2 className="text-sm font-semibold text-text-primary mb-1 flex items-center gap-2"><UserRound className="w-4 h-4" /> My Git accounts</h2>
      <p className="text-xs text-text-muted mb-3">
        Your own GitHub, GitLab or other Git tokens. Only you can see them. An app uses one only when you pick it under the app&apos;s settings, and keeps using it for its deploys and auto-updates, whoever starts them.
      </p>
      <GitAccountList ownerType="personal" />
    </Card>
  );
}

function hostOf(repo: string): string {
  try {
    return new URL(repo).host.toLowerCase();
  } catch {
    return "";
  }
}

/** App settings: which Git account fetches the repository, and a check that it can. */
export function AppGitAccount({
  app,
  onSave,
  busy,
}: {
  app: { id: string; gitRepo: string; gitBranch: string; gitAccountId: string | null; project: { id: string } };
  onSave: (body: Record<string, unknown>, what: string) => void;
  busy: boolean;
}) {
  const api = useApi();
  const [value, setValue] = useState(app.gitAccountId ?? "");
  const [rows, setRows] = useState<GitAccount[] | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    api<GitAccount[]>(`/api/git-accounts?projectId=${encodeURIComponent(app.project.id)}`).then((r) => setRows(r.ok ? (r.data as unknown as GitAccount[]) : []));
  }, [api, app.project.id]);
  useEffect(() => setCheck(null), [value]);

  const host = hostOf(app.gitRepo);
  const options = (rows ?? []).filter((a) => a.host === host);
  const keptOther = value && rows && !rows.some((a) => a.id === value);
  const picked = options.find((a) => a.id === value);
  const runCheck = async () => {
    setChecking(true);
    const r = await api<{ ok: boolean; message: string }>(`/api/apps/${app.id}/git-access`, { method: "POST", body: { gitAccountId: value || null } });
    setChecking(false);
    const d = r.data as { ok?: boolean; message?: string; error?: string };
    setCheck({ ok: !!(r.ok && d.ok), message: d.message ?? d.error ?? "Check failed" });
  };
  return (
    <Card className="p-5 space-y-3">
      <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2"><GitBranch className="w-4 h-4" /> Git account</h3>
      <p className="text-xs text-text-muted">
        The token used to fetch {app.gitRepo || "the repository"}, for deploys and update checks. Automatic tries this project&apos;s Git accounts for {host || "the host"}, then the shared ones, then the GitHub token in Settings.
      </p>
      <Field label="Fetch with" hint={picked?.ownerType === "personal" ? "Your personal account: everyone's deploys of this app will use it" : undefined}>
        <Select value={value} onChange={(e) => setValue(e.target.value)} disabled={rows === null}>
          <option value="">Automatic</option>
          {keptOther && <option value={value}>Picked by someone else</option>}
          {options.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.username}@{a.host}){a.ownerType === "personal" ? " · mine" : a.projectName ? ` · ${a.projectName}` : " · shared"}
            </option>
          ))}
        </Select>
      </Field>
      {check && (
        <p className={check.ok ? "text-xs text-success flex items-start gap-1" : "text-xs text-danger flex items-start gap-1"}>
          {check.ok ? <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> : <XCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />}
          <span>{check.message}</span>
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={runCheck} loading={checking}>{!checking && <ShieldCheck className="w-4 h-4" />} Check access</Button>
        <Button onClick={() => onSave({ gitAccountId: value || null }, "Git account")} loading={busy} disabled={value === (app.gitAccountId ?? "")}>Save</Button>
      </div>
    </Card>
  );
}
