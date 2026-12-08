/**
 * The DeployNow guide: one source of truth for the in-app docs, the MCP prompt,
 * tool and resources, the deploynow-ready skill and the Claude Code / Codex
 * plugins.
 *
 * The text lives in docs/guide/*.md. scripts/build-guide.mts turns it into
 * content.generated.ts (for the app) and writes the skill and the public plugin
 * folders; a test fails when they are out of date.
 *
 * This file has no imports and no Node APIs: the browser uses it for the guide
 * pages, and the build script loads it directly with Node's type stripping.
 */
export interface GuideTopic {
  slug: string;
  title: string;
  summary: string;
  /** lucide icon name */
  icon: string;
  order: number;
  markdown: string;
}

/** The topic an AI assistant follows to prepare a repository */
export const PREPARE_SLUG = "prepare-app";
/** Placeholder for the address of this DeployNow, filled in wherever it is known */
export const URL_TOKEN = "{{DEPLOYNOW_URL}}";
export const EXAMPLE_URL = "https://deploynow.example.com";
export const GITHUB_DOCS = "https://github.com/encorp-io/deploynow/blob/main/docs/guide";
export const SKILL_NAME = "deploynow-ready";
export const PLUGIN_NAME = "deploynow";

export const SKILL_DESCRIPTION =
  'Prepare a repository for deployment with DeployNow. Use when the user asks to "prepare this app for DeployNow", "make this DeployNow-ready", "deploy this with DeployNow", "set up deploys", "add a Dockerfile and CI", "dockerize this app" or "ship this to my server", or wants a GitHub Actions workflow that builds a Docker image, a docker-compose.yml and a .env.example for a self-hosted DeployNow server.';

/** Parse one docs/guide/<slug>.md file: a small `key: value` front matter, then Markdown. */
export function parseGuideFile(slug: string, text: string): GuideTopic {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`docs/guide/${slug}.md has no front matter`);
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!meta.title) throw new Error(`docs/guide/${slug}.md has no title`);
  return {
    slug,
    title: meta.title,
    summary: meta.summary ?? "",
    icon: meta.icon ?? "book-open",
    order: Number(meta.order ?? 99),
    markdown: m[2].trim() + "\n",
  };
}

export function sortTopics(topics: GuideTopic[]): GuideTopic[] {
  return [...topics].sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export interface RenderOptions {
  /** This DeployNow's address; without it a placeholder is used */
  url?: string | null;
  /**
   * How links to other guide pages are written:
   *  app      /guide/<slug> (inside DeployNow)
   *  absolute <url>/guide/<slug> (for an AI assistant talking to this DeployNow)
   *  github   the Markdown file on GitHub (skills and plugins, which outlive one server)
   */
  links: "app" | "absolute" | "github";
}

/** Fill in this DeployNow's address and rewrite guide links for where the text is going. */
export function renderGuide(markdown: string, opts: RenderOptions): string {
  const url = (opts.url || EXAMPLE_URL).replace(/\/+$/, "");
  let out = markdown.split(URL_TOKEN).join(url);
  if (opts.links !== "app") {
    out = out.replace(/\]\(\/guide\/([a-z0-9-]+)(#[^)]*)?\)/g, (_, slug: string, hash = "") =>
      opts.links === "github" ? `](${GITHUB_DOCS}/${slug}.md${hash})` : `](${url}/guide/${slug}${hash})`,
    );
  }
  return out;
}

/** GitHub-style heading anchor, the same one the in-app renderer gives headings. */
export function headingId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_[\]()]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function prepareTopic(topics: GuideTopic[]): GuideTopic {
  const t = topics.find((x) => x.slug === PREPARE_SLUG);
  if (!t) throw new Error(`docs/guide/${PREPARE_SLUG}.md is missing`);
  return t;
}

/** The instructions an AI assistant gets for "prepare this app for DeployNow" (MCP prompt, tool and resource). */
export function prepareInstructions(topics: GuideTopic[], url?: string | null, notes?: string): string {
  const t = prepareTopic(topics);
  const extra = notes?.trim() ? `\n\n## Notes from the user\n\n${notes.trim().slice(0, 4000)}\n` : "";
  return `# ${t.title}\n\n${renderGuide(t.markdown, { url, links: url ? "absolute" : "github" })}`.trimEnd() + extra + "\n";
}

/** SKILL.md of the deploynow-ready skill (Claude Code, Claude apps, Codex and any agent that reads skills). */
export function skillMarkdown(topics: GuideTopic[], url?: string | null): string {
  const t = prepareTopic(topics);
  const body = renderGuide(t.markdown, { url, links: "github" });
  const where = url ? `the DeployNow at ${url} (MCP server ${url}/mcp)` : "a DeployNow MCP server";
  return `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESCRIPTION}\n---\n\n# Make a repository DeployNow-ready\n\n[DeployNow](${REPO}) is a self-hosted deploy platform for Docker machines: it runs apps from container images, Dockerfiles or compose files, routes domains with HTTPS, keeps variables and secrets encrypted, updates apps and backs up their data.\n\n${body.trimEnd()}\n\n## Deploying through the DeployNow connection\n\nWhen ${where} is connected, follow step 10 to set the app up and deploy it with its tools: create_project, create_app (dry_run first), set_app_env for plain values, request_env_secrets for secrets (the user types them into DeployNow; no tool takes a secret value), add_domain, create_backup_policy, get_app_readiness and deploy_app. Follow deployments with get_deployment, and use container_logs when something fails.\n`;
}

export interface PackFile {
  path: string;
  content: string | Uint8Array;
}

export type PluginTarget = "claude" | "codex";

interface PluginInfo {
  version: string;
  /** This DeployNow's address. Without it, the plugin reads DEPLOYNOW_URL (the public, publishable copy). */
  url?: string | null;
  /** False when AI connectors are turned off on this server */
  mcp?: boolean;
}

const HOMEPAGE = "https://deploynow.encorp.ai";
const REPO = "https://github.com/encorp-io/deploynow";

function cleanVersion(v: string): string {
  const m = /^v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(v.trim());
  return m ? m[1] : "0.0.0-dev";
}

const PREPARE_COMMAND = `---
description: Prepare this repository for deployment with DeployNow (Dockerfile, CI image, compose, .env.example, health check)
argument-hint: "[anything special about this app]"
---

Use the ${SKILL_NAME} skill to prepare this repository for DeployNow. Follow every step of the skill, keep the project working locally, never commit secrets, and finish with the short report it asks for.

$ARGUMENTS
`;

const DEPLOY_COMMAND = `---
description: Deploy this app with DeployNow and follow the deployment until it finishes
argument-hint: "[project/environment/app or app id]"
---

Deploy with the DeployNow MCP tools. Find the app with list_projects (match $ARGUMENTS, or this repository's name or image), confirm the app and environment with the user if more than one fits, If no app fits, offer to set it up first (step 10 of the deploynow-ready skill: create_app with dry_run, request_env_secrets for secrets, add_domain). Call get_app_readiness, then deploy_app; if it returns confirmationRequired, give the user the link and wait with get_confirmation. Then follow get_deployment until it succeeds or fails. On failure, read the deployment log and container_logs, explain the cause and suggest a fix. If the deploynow MCP server isn't connected, say how to connect it (see the plugin README) and stop.

$ARGUMENTS
`;

function claudeReadme(info: PluginInfo, mcpUrl: string | null): string {
  const mcp = mcpUrl
    ? info.url
      ? `The plugin connects Claude Code to **${info.url}** (\`${mcpUrl}\`). The first time a DeployNow tool is used, Claude Code opens a browser window to sign in and choose what it may do; run \`/mcp\` to see the connection.`
      : `The plugin connects Claude Code to your DeployNow through \`$DEPLOYNOW_URL/mcp\`. Set \`DEPLOYNOW_URL\` (for example \`export DEPLOYNOW_URL=${EXAMPLE_URL}\`) before starting Claude Code, or download the plugin from your own DeployNow (**Guide → Prepare an app with AI**), which has the address filled in.`
    : "AI connectors are turned off on this DeployNow, so the plugin has no MCP connection; the skill and the prepare command still work.";
  return `# DeployNow plugin for Claude Code

Version ${cleanVersion(info.version)}. Teaches Claude to prepare any repository for [DeployNow](${HOMEPAGE}) and to deploy it.

| Part | What it does |
|---|---|
| \`${SKILL_NAME}\` skill | Adds a production Dockerfile, a GitHub Actions workflow that publishes a multi-arch image to GHCR, a DeployNow-ready docker-compose.yml, .env.example, a health endpoint and DEPLOY.md. Claude uses it when you say *"prepare this app for DeployNow"*. |
| \`/${PLUGIN_NAME}:prepare\` | Runs the skill on the current repository. |
| \`/${PLUGIN_NAME}:deploy\` | Deploys the app with DeployNow and follows the deployment. |
| MCP connection | ${mcpUrl ? "DeployNow's tools: apps, deployments, logs, metrics, backups, tasks." : "Not included."} |

## Install

Unzip the download, then inside Claude Code:

\`\`\`
/plugin marketplace add <path to the unzipped folder>
/plugin install ${PLUGIN_NAME}@${PLUGIN_NAME}
\`\`\`

Or from the public repository: \`/plugin marketplace add encorp-io/deploynow\`, then the same install command.

## Connection

${mcp}

## Claude apps (claude.ai, desktop)

Upload \`skills/${SKILL_NAME}\` as a zip under Settings → Capabilities → Skills, and add ${mcpUrl ? `\`${mcpUrl}\`` : "your DeployNow's `/mcp` address"} as a custom connector under Settings → Connectors.

The instructions match the DeployNow guide: ${GITHUB_DOCS}/${PREPARE_SLUG}.md
`;
}

function codexReadme(info: PluginInfo, mcpUrl: string | null): string {
  const shownUrl = mcpUrl ?? `${EXAMPLE_URL}/mcp`;
  const mcp = mcpUrl
    ? `## 3. Connect Codex to DeployNow (MCP)

\`\`\`bash
codex mcp add ${PLUGIN_NAME} --url ${shownUrl}
codex mcp login ${PLUGIN_NAME}
\`\`\`

\`login\` opens a browser to sign in to DeployNow and choose what Codex may do. Or copy \`config.toml\` into \`~/.codex/config.toml\`.${info.url ? "" : ` Replace \`${EXAMPLE_URL}\` with your DeployNow's address, or download this bundle from your DeployNow (**Guide → Prepare an app with AI**) to get it filled in.`}

## ChatGPT

In ChatGPT, turn on developer mode (Settings → Apps & Connectors → Advanced), create a connector with the URL \`${shownUrl}\` and sign in. Then ask *"prepare this app for DeployNow"* or *"deploy shop to production"*.
`
    : "AI connectors are turned off on this DeployNow, so there is no MCP connection; the skill and AGENTS.md still work.\n";
  return `# DeployNow for OpenAI Codex and ChatGPT

Version ${cleanVersion(info.version)}. Teaches Codex to prepare any repository for [DeployNow](${HOMEPAGE}) and, with the MCP connection, to deploy it.

## 1. Skill

Copy the skill to Codex's skills folder:

\`\`\`bash
mkdir -p ~/.codex/skills && cp -R skills/${SKILL_NAME} ~/.codex/skills/
\`\`\`

Then ask Codex: *"prepare this app for DeployNow"*.

## 2. AGENTS.md (optional)

For a repository that should always deploy with DeployNow, append \`AGENTS.md\` from this bundle to the repository's \`AGENTS.md\`. It holds the same instructions, for agents that don't load skills.

${mcp}
The instructions match the DeployNow guide: ${GITHUB_DOCS}/${PREPARE_SLUG}.md
`;
}

/** A Claude Code marketplace listing the plugin at `source` (relative to the marketplace root). */
export function marketplaceJson(version: string, source: string): string {
  return (
    JSON.stringify(
      {
        name: PLUGIN_NAME,
        owner: { name: "encorp.ai", url: "https://encorp.ai" },
        metadata: { description: "DeployNow plugins for AI coding agents" },
        plugins: [{ name: PLUGIN_NAME, source, description: PLUGIN_DESCRIPTION, version: cleanVersion(version), homepage: HOMEPAGE, license: "MIT" }],
      },
      null,
      2,
    ) + "\n"
  );
}

const PLUGIN_DESCRIPTION = "Prepare any repository for DeployNow (Dockerfile, CI image, compose, .env.example, health check) and deploy it from your AI assistant.";

/**
 * What a person downloads from DeployNow: for Claude, a folder that is its own
 * marketplace (marketplace.json + plugins/deploynow), so `plugin marketplace add`
 * works on it; for Codex, the bundle as is.
 */
export function downloadFiles(target: PluginTarget, topics: GuideTopic[], info: PluginInfo): PackFile[] {
  const files = pluginFiles(target, topics, info);
  if (target === "codex") return files;
  return [
    { path: ".claude-plugin/marketplace.json", content: marketplaceJson(info.version, `./plugins/${PLUGIN_NAME}`) },
    { path: "README.md", content: files.find((f) => f.path === "README.md")!.content },
    ...files.map((f) => ({ ...f, path: `plugins/${PLUGIN_NAME}/${f.path}` })),
  ];
}

/** The files of the Claude Code plugin (relative to the plugin folder) or the Codex bundle. */
export function pluginFiles(target: PluginTarget, topics: GuideTopic[], info: PluginInfo): PackFile[] {
  const version = cleanVersion(info.version);
  const base = info.url ? info.url.replace(/\/+$/, "") : null;
  const mcpUrl = info.mcp === false ? null : base ? `${base}/mcp` : target === "claude" ? "${DEPLOYNOW_URL}/mcp" : `${EXAMPLE_URL}/mcp`;
  const skill = skillMarkdown(topics, base);
  const description = PLUGIN_DESCRIPTION;

  if (target === "claude") {
    const files: PackFile[] = [
      {
        path: ".claude-plugin/plugin.json",
        content: JSON.stringify(
          {
            name: PLUGIN_NAME,
            version,
            description,
            author: { name: "encorp.ai", url: "https://encorp.ai" },
            homepage: HOMEPAGE,
            repository: REPO,
            license: "MIT",
            keywords: ["deploynow", "deploy", "docker", "compose", "self-hosted", "mcp"],
          },
          null,
          2,
        ) + "\n",
      },
      { path: `skills/${SKILL_NAME}/SKILL.md`, content: skill },
      { path: "commands/prepare.md", content: PREPARE_COMMAND },
      { path: "commands/deploy.md", content: DEPLOY_COMMAND },
      { path: "README.md", content: claudeReadme(info, mcpUrl) },
    ];
    if (mcpUrl) files.push({ path: ".mcp.json", content: JSON.stringify({ mcpServers: { [PLUGIN_NAME]: { type: "http", url: mcpUrl } } }, null, 2) + "\n" });
    return files;
  }

  const agents = `## Deploying with DeployNow\n\nThis project deploys with DeployNow${base ? ` (${base})` : ""}. When asked to prepare, dockerize or deploy it, follow these instructions.\n\n${renderGuide(prepareTopic(topics).markdown, { url: base, links: "github" })}`;
  const files: PackFile[] = [
    { path: `skills/${SKILL_NAME}/SKILL.md`, content: skill },
    { path: "AGENTS.md", content: agents },
    { path: "README.md", content: codexReadme(info, mcpUrl) },
  ];
  if (mcpUrl) {
    files.push({
      path: "config.toml",
      content: `# Add to ~/.codex/config.toml, then run: codex mcp login ${PLUGIN_NAME}\n[mcp_servers.${PLUGIN_NAME}]\nurl = "${mcpUrl}"\n# Instead of signing in, a DeployNow API token (Account → API tokens) in an environment variable:\n# bearer_token_env_var = "DEPLOYNOW_TOKEN"\n`,
    });
  }
  return files;
}
