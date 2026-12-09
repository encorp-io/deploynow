/**
 * Checking an app's source before it is saved (MCP create_app, update_app_source):
 *
 *  - Git: the repository and branch exist and DeployNow can read them with the
 *    Settings GitHub token; the Dockerfile or compose file is there.
 *  - compose: every rule of the compose policy it breaks, in file order (not
 *    only the first, as a deploy reports), and the files it names stay inside
 *    the repository.
 *  - images: each one resolves in its registry with the login the app would
 *    pull with (a manifest lookup, nothing is downloaded).
 *  - .env.example (or ${VAR} in the compose file): the variables the app
 *    expects, with a guess at which are secrets (the Import .env rules).
 *
 * Nothing here writes to the database. A check never sees a secret value.
 */
import fs from "fs";
import os from "os";
import path from "path";
import YAML from "yaml";
import { checkout } from "../deploy/git";
import { remoteBranchHead } from "../apps/autoUpdate";
import { checkComposeFiles, composePolicyTrusted, composeRuntimeViolations, ComposePolicyError, type ComposeViolation } from "../deploy/composePolicy";
import { looksSecret, parseDotenv } from "../apps/dotenv";
import { registryDigests } from "../registryDigests";
import { registryAuthFor, type PullContext } from "../registryAuth";
import { diagnoseGithubAccess, gitCredentials, type GitContext } from "../gitAccounts";
import type { SourceType } from "../apps/config";

export interface ExpectedEnv {
  key: string;
  /** The name looks like it holds a credential: ask a person for it (request_env_secrets) */
  secretGuess: boolean;
  /** The compose file gives a ${KEY:-default}: the app runs without it */
  hasDefault: boolean;
  /**
   * .env.example suggests a value for a plain variable. DeployNow never applies
   * it, so an unset one is a warning (it may be optional), not a blocker.
   */
  exampleValue?: boolean;
}

export interface DatabaseService {
  service: string;
  engine: "postgres" | "mysql" | "mongo" | "redis";
  /** container_name from the compose file, when it sets one */
  container?: string;
}

/** What a check found, stored on the app as sourceCheck. */
export interface SourceInfo {
  services: string[];
  exposedPorts: Record<string, number[]>;
  expectedEnv: ExpectedEnv[];
  images: string[];
  databases: DatabaseService[];
  checkedAt: string;
  /** The source fields checked (sourceKey) and, for Git, the commit: a stored check is reused only while both match */
  sourceKey?: string;
  revision?: string;
}

/** What identifies a source: when any of it changes, a stored check is stale. */
export function sourceKey(input: Omit<SourceInput, "pull">): string {
  const { sourceType, image, gitRepo, gitBranch, composePath, dockerfilePath, buildContext, composeInline } = input;
  return JSON.stringify([sourceType, image ?? "", gitRepo ?? "", gitBranch || "main", composePath ?? "", dockerfilePath ?? "", buildContext ?? "", composeInline ?? ""]);
}

export interface SourceCheckResult {
  ok: boolean;
  /** Problems that stop the app from deploying (repository, branch, file, image, policy) */
  errors: string[];
  /** Compose policy rules the file breaks, in file order */
  violations: (ComposeViolation & { service?: string })[];
  warnings: string[];
  info: SourceInfo;
}

export interface SourceInput {
  sourceType: SourceType;
  slug: string;
  image?: string;
  gitRepo?: string;
  gitBranch?: string;
  composePath?: string;
  dockerfilePath?: string;
  buildContext?: string;
  composeInline?: string;
  pull?: PullContext;
  /** Which Git account fetches the repository */
  git?: GitContext;
}

export interface CheckDeps {
  branchHead(repo: string, branch: string, git?: GitContext): Promise<string>;
  /** Shallow checkout of the branch into dir */
  fetchRepo(dir: string, repo: string, branch: string, git?: GitContext): Promise<void>;
  /** null when the registry doesn't have the image; throws on auth or network errors */
  imageExists(image: string, pull: PullContext | undefined): Promise<boolean>;
}

export const defaultDeps: CheckDeps = {
  branchHead: async (repo, branch, git) => remoteBranchHead(repo, branch, await gitCredentials(repo, git), { diagnose: diagnoseGithubAccess }),
  fetchRepo: async (dir, repo, branch, git) => {
    await checkout(dir, repo, { branch }, { tokens: await gitCredentials(repo, git), log: () => {}, diagnose: diagnoseGithubAccess });
  },
  imageExists: async (image, pull) => {
    const auth = await registryAuthFor(image, pull);
    const creds = auth?.username ? { username: auth.username, password: auth.password ?? "" } : undefined;
    return !!(await registryDigests(image, { auth: creds }));
  },
};

const DB_IMAGES: [RegExp, DatabaseService["engine"]][] = [
  [/(^|\/)(postgres|postgis\/postgis|pgvector\/pgvector|timescale\/timescaledb[\w-]*)(:|@|$)/, "postgres"],
  [/(^|\/)(mysql|mariadb|percona)(:|@|$)/, "mysql"],
  [/(^|\/)mongo(:|@|$)/, "mongo"],
  [/(^|\/)(redis|valkey\/valkey|redis-stack-server|redis\/redis-stack-server)(:|@|$)/, "redis"],
];

export function databaseEngine(image: string): DatabaseService["engine"] | null {
  const ref = image.trim().toLowerCase();
  for (const [re, engine] of DB_IMAGES) if (re.test(ref)) return engine;
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** ${VAR}, ${VAR:-x}, ${VAR-x}, ${VAR:?err} and $VAR in a compose file. */
export function composeVariables(text: string): { key: string; hasDefault: boolean }[] {
  const out = new Map<string, boolean>();
  const re = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0] === "$$") continue;
    const key = m[1] ?? m[3];
    const op = m[2] ?? "";
    const hasDefault = op === "-" || op === ":-" || op === "+" || op === ":+";
    out.set(key, (out.get(key) ?? false) || hasDefault);
  }
  return [...out].map(([key, hasDefault]) => ({ key, hasDefault }));
}

/** Resolve ${VAR:-default} in an image reference with the defaults only. */
function imageWithDefaults(image: string): string | null {
  const v = image.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g, (_all, _k, d: string) => d);
  return v.includes("$") ? null : v.trim();
}

function portNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (isObj(v)) return portNumber(v.target);
  const s = String(v ?? "").split("/")[0];
  const last = s.split(":").pop() ?? "";
  const n = Number(last.split("-")[0]);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** Services, exposed ports, images and databases of a compose document. */
export function describeCompose(doc: unknown): { services: string[]; exposedPorts: Record<string, number[]>; images: string[]; databases: DatabaseService[]; published: string[] } {
  const services = isObj(doc) && isObj(doc.services) ? doc.services : {};
  const exposedPorts: Record<string, number[]> = {};
  const images = new Set<string>();
  const databases: DatabaseService[] = [];
  const published: string[] = [];
  for (const [name, svc] of Object.entries(services)) {
    if (!isObj(svc)) continue;
    const ports = new Set<number>();
    for (const e of Array.isArray(svc.expose) ? svc.expose : []) {
      const n = portNumber(e);
      if (n) ports.add(n);
    }
    for (const p of Array.isArray(svc.ports) ? svc.ports : []) {
      const n = portNumber(p);
      if (n) ports.add(n);
      published.push(name);
    }
    if (ports.size) exposedPorts[name] = [...ports].sort((a, b) => a - b);
    if (typeof svc.image === "string" && svc.image.trim()) {
      const resolved = imageWithDefaults(svc.image);
      if (resolved && svc.build === undefined) images.add(resolved);
      const engine = databaseEngine(resolved ?? svc.image);
      if (engine) databases.push({ service: name, engine, ...(typeof svc.container_name === "string" && svc.container_name ? { container: svc.container_name } : {}) });
    }
  }
  return { services: Object.keys(services), exposedPorts, images: [...images], databases, published: [...new Set(published)] };
}

/** EXPOSE lines of a Dockerfile. */
export function dockerfilePorts(text: string): number[] {
  const out = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*EXPOSE\s+(.+)$/i.exec(line);
    if (!m) continue;
    for (const part of m[1].split(/\s+/)) {
      const n = Number(part.split("/")[0]);
      if (Number.isInteger(n) && n > 0 && n < 65536) out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.template", "example.env", ".env.dist"];

/**
 * The variables an app expects: .env.example first, then ${VAR} in the compose file.
 * Values in .env.example are never defaults: DeployNow doesn't apply them. For a
 * plain variable it is noted as exampleValue (maybe optional); for a secret it is
 * a placeholder (change-me). Only ${VAR:-default} in the compose file is a default.
 */
export function expectedEnvFrom(example: string | null, composeText: string | null): ExpectedEnv[] {
  const out = new Map<string, ExpectedEnv>();
  if (example) {
    for (const e of parseDotenv(example).entries) {
      const secretGuess = looksSecret(e.key);
      out.set(e.key, { key: e.key, secretGuess, hasDefault: false, ...(!secretGuess && e.value !== "" ? { exampleValue: true } : {}) });
    }
  }
  if (composeText) {
    for (const v of composeVariables(composeText)) {
      const known = out.get(v.key);
      if (!known) out.set(v.key, { key: v.key, secretGuess: looksSecret(v.key), hasDefault: v.hasDefault });
      else if (v.hasDefault) {
        known.hasDefault = true;
        delete known.exampleValue;
      } else delete known.exampleValue;
    }
  }
  return [...out.values()].slice(0, 300);
}

function readIf(file: string, max = 512 * 1024): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function findExample(root: string, dirs: string[]): string | null {
  for (const d of dirs) {
    for (const name of ENV_EXAMPLES) {
      const text = readIf(path.join(root, d, name));
      if (text !== null) return text;
    }
  }
  return null;
}

/** Check a source. Never throws for a bad source: problems come back in errors and violations. */
export async function checkSource(input: SourceInput, deps: CheckDeps = defaultDeps): Promise<SourceCheckResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const violations: SourceCheckResult["violations"] = [];
  const info: SourceInfo = { services: [], exposedPorts: {}, expectedEnv: [], images: [], databases: [], checkedAt: new Date().toISOString(), sourceKey: sourceKey(input) };

  const checkCompose = (text: string, root: string | null, composeDir: string | null) => {
    let doc: unknown;
    try {
      doc = YAML.parse(text, { maxAliasCount: 100 });
    } catch (err) {
      errors.push(`The compose file isn't valid YAML: ${(err as Error).message.split("\n")[0]}`);
      return;
    }
    if (!isObj(doc) || !isObj(doc.services) || !Object.keys(doc.services).length) {
      errors.push("The compose file has no services");
      return;
    }
    const d = describeCompose(doc);
    Object.assign(info, { services: d.services, exposedPorts: d.exposedPorts, images: d.images, databases: d.databases });
    for (const v of composeRuntimeViolations(doc, { slug: input.slug, proxyNetwork: null })) {
      const svc = /^Service "([^"]+)"/.exec(v.message)?.[1];
      violations.push({ ...v, ...(svc ? { service: svc } : {}) });
    }
    if (violations.length && composePolicyTrusted()) {
      warnings.push("DEPLOYNOW_COMPOSE_POLICY=trusted is set on this server, so these compose rules aren't enforced here");
      violations.length = 0;
    }
    try {
      checkComposeFiles(doc, root ?? "/nonexistent-deploynow-inline", composeDir ?? root ?? "/nonexistent-deploynow-inline");
    } catch (err) {
      if (err instanceof ComposePolicyError) violations.push({ rule: "files", message: err.message });
      else throw err;
    }
    if (d.published.length) {
      warnings.push(`${d.published.join(", ")} publish${d.published.length === 1 ? "es" : ""} host ports with ports:. Prefer a domain (add_domain); published ports skip HTTPS and can clash with other apps.`);
    }
  };

  if (input.sourceType === "image") {
    info.services = ["app"];
    info.images = input.image ? [input.image] : [];
  }

  if (input.sourceType === "compose") {
    checkCompose(input.composeInline ?? "", null, null);
    info.expectedEnv = expectedEnvFrom(null, input.composeInline ?? "");
  }

  if (input.sourceType === "git-dockerfile" || input.sourceType === "git-compose") {
    const repo = input.gitRepo ?? "";
    const branch = input.gitBranch || "main";
    let reachable = false;
    try {
      info.revision = await deps.branchHead(repo, branch, input.git);
      reachable = true;
    } catch (err) {
      const msg = (err as Error).message;
      // An access failure already says what to fix
      errors.push(/refused|didn't accept|doesn't exist for|no Git account/.test(msg) ? msg : `${msg}. Check the URL and branch, and that a Git account can read the repository.`);
    }
    if (reachable) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dn-source-check-"));
      try {
        await deps.fetchRepo(dir, repo, branch, input.git);
        if (input.sourceType === "git-compose") {
          const composePath = input.composePath || "docker-compose.yml";
          const text = readIf(path.join(dir, composePath));
          if (text === null) {
            errors.push(`${composePath} isn't in ${branch}`);
          } else {
            const composeDir = path.dirname(path.join(dir, composePath));
            checkCompose(text, dir, composeDir);
            const rel = path.relative(dir, composeDir) || ".";
            info.expectedEnv = expectedEnvFrom(findExample(dir, rel === "." ? ["."] : [rel, "."]), text);
          }
        } else {
          const context = input.buildContext || ".";
          const dockerfile = input.dockerfilePath || "Dockerfile";
          const text = readIf(path.join(dir, dockerfile)) ?? readIf(path.join(dir, context, dockerfile));
          if (text === null) errors.push(`${dockerfile} isn't in ${branch}`);
          info.services = ["app"];
          const ports = text ? dockerfilePorts(text) : [];
          if (ports.length) info.exposedPorts = { app: ports };
          info.expectedEnv = expectedEnvFrom(findExample(dir, context === "." ? ["."] : [context, "."]), null);
        }
      } catch (err) {
        errors.push(`Couldn't check out ${branch}: ${(err as Error).message}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  // Images the app pulls (compose services with a build: are built, not pulled)
  for (const image of info.images.slice(0, 20)) {
    try {
      if (!(await deps.imageExists(image, input.pull))) errors.push(`The image ${image} isn't in its registry (wrong name or tag?)`);
    } catch (err) {
      const msg = (err as Error).message;
      errors.push(/401|403|denied|unauthori[sz]ed/i.test(msg)
        ? `DeployNow can't pull ${image} with the registry logins it has: add one with request_registry_login or pick one with registryLoginId`
        : `Couldn't check ${image}: ${msg.slice(0, 200)}`);
    }
  }

  if (info.databases.length) info.databases = info.databases.slice(0, 20);
  return { ok: errors.length === 0 && violations.length === 0, errors, violations, warnings, info };
}

export function parseSourceInfo(raw: string | null | undefined): SourceInfo | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as SourceInfo;
    return v && Array.isArray(v.expectedEnv) ? v : null;
  } catch {
    return null;
  }
}
