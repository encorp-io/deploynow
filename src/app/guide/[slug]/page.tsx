"use client";

import Link from "next/link";
import { use } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import Markdown from "@/components/Markdown";
import { PrepareWithAi, guideUrl, topicIcon, useGuideInfo } from "@/components/Guide";
import { GUIDE_TOPICS } from "@/lib/guide/content.generated";
import { headingId, renderGuide, PREPARE_SLUG } from "@/lib/guide/pack";

export default function GuideTopicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const info = useGuideInfo();
  const index = GUIDE_TOPICS.findIndex((t) => t.slug === slug);
  const topic = GUIDE_TOPICS[index];
  if (!topic) {
    return (
      <EmptyState title="No such page in the guide">
        <Link href="/guide" className="text-accent hover:underline">Back to the guide</Link>
      </EmptyState>
    );
  }
  const Icon = topicIcon(topic.icon);
  const source = renderGuide(topic.markdown, { url: guideUrl(info), links: "app" });
  const toc = [...source.matchAll(/^## (.+)$/gm)].map((m) => m[1].replace(/`/g, ""));
  const prev = GUIDE_TOPICS[index - 1];
  const next = GUIDE_TOPICS[index + 1];

  return (
    <div className="max-w-6xl">
      <PageHeader
        crumbs={[{ label: "Guide", href: "/guide" }, { label: topic.title }]}
        title={
          <span className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-accent/10 text-accent flex items-center justify-center ring-1 ring-inset ring-accent/20 flex-shrink-0">
              <Icon className="w-5 h-5" />
            </span>
            {topic.title}
          </span>
        }
        subtitle={topic.summary}
      />
      <div className="grid xl:grid-cols-[minmax(0,1fr)_220px] gap-8 animate-page-in">
        <div className="min-w-0 space-y-6">
          {slug === PREPARE_SLUG && <PrepareWithAi info={info} />}
          <Card className="px-5 py-6 sm:px-8 sm:py-7">
            <Markdown source={source} />
          </Card>
          <nav aria-label="More of the guide" className="grid sm:grid-cols-2 gap-3">
            {prev ? (
              <Link href={`/guide/${prev.slug}`} className="dn-surface border border-border rounded-xl px-4 py-3 hover:border-accent/40">
                <span className="flex items-center gap-1 text-xs text-text-muted"><ArrowLeft className="w-3.5 h-3.5" /> Previous</span>
                <span className="block text-sm font-medium text-text-primary mt-0.5">{prev.title}</span>
              </Link>
            ) : <span />}
            {next && (
              <Link href={`/guide/${next.slug}`} className="dn-surface border border-border rounded-xl px-4 py-3 hover:border-accent/40 sm:text-right">
                <span className="flex items-center sm:justify-end gap-1 text-xs text-text-muted">Next <ArrowRight className="w-3.5 h-3.5" /></span>
                <span className="block text-sm font-medium text-text-primary mt-0.5">{next.title}</span>
              </Link>
            )}
          </nav>
        </div>
        {toc.length > 1 && (
          <aside className="hidden xl:block">
            <div className="sticky top-8">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-text-muted mb-2">On this page</p>
              <ul className="space-y-1.5 text-sm border-l border-border">
                {toc.map((h) => (
                  <li key={h}>
                    <a href={`#${headingId(h)}`} className="block pl-3 -ml-px border-l border-transparent text-text-secondary hover:text-text-primary hover:border-accent">{h}</a>
                  </li>
                ))}
              </ul>
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-text-muted mt-6 mb-2">Guide</p>
              <ul className="space-y-1.5 text-sm">
                {GUIDE_TOPICS.map((t) => (
                  <li key={t.slug}>
                    <Link href={`/guide/${t.slug}`} aria-current={t.slug === slug ? "page" : undefined} className={t.slug === slug ? "text-accent font-medium" : "text-text-secondary hover:text-text-primary"}>{t.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
