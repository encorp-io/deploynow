/**
 * The DeployNow guide for the app and the MCP server. The text comes from
 * docs/guide/*.md through content.generated.ts (npm run guide).
 */
import { GUIDE_TOPICS } from "./content.generated";
import { prepareInstructions, renderGuide, PREPARE_SLUG, type GuideTopic } from "./pack";

export { GUIDE_TOPICS, PREPARE_SLUG };
export type { GuideTopic };

export function guideTopic(slug: string): GuideTopic | undefined {
  return GUIDE_TOPICS.find((t) => t.slug === slug);
}

/** "Prepare this app for DeployNow": the instructions an AI assistant follows, with this server's address filled in. */
export function prepareAppInstructions(url: string, notes?: string): string {
  return prepareInstructions(GUIDE_TOPICS, url, notes);
}

/** One guide page as Markdown for an AI assistant, with absolute links to this server. */
export function guideMarkdown(topic: GuideTopic, url: string): string {
  return `# ${topic.title}\n\n${renderGuide(topic.markdown, { url, links: "absolute" })}`;
}

export const GUIDE_RESOURCE_PREFIX = "deploynow://guide/";
