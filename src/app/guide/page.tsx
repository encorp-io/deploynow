"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { PrepareWithAi, topicIcon, useGuideInfo } from "@/components/Guide";
import { GUIDE_TOPICS } from "@/lib/guide/content.generated";

export default function GuidePage() {
  const info = useGuideInfo();
  return (
    <div className="max-w-6xl">
      <PageHeader title="Guide" subtitle="How DeployNow works, what an app needs to be deployable, and how to get your AI assistant to do the work." />
      <div className="space-y-8 animate-page-in">
        <PrepareWithAi info={info} />
        <section aria-labelledby="topics">
          <h2 id="topics" className="text-sm font-semibold text-text-primary mb-3">Topics</h2>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
            {GUIDE_TOPICS.map((t) => {
              const Icon = topicIcon(t.icon);
              return (
                <Link
                  key={t.slug}
                  href={`/guide/${t.slug}`}
                  className="group dn-surface border border-border rounded-2xl p-5 hover:border-accent/40 hover:bg-bg-card-hover transition-colors"
                >
                  <span className="flex items-center justify-between">
                    <span className="w-9 h-9 rounded-xl bg-accent/10 text-accent flex items-center justify-center ring-1 ring-inset ring-accent/20">
                      <Icon className="w-[18px] h-[18px]" />
                    </span>
                    <ArrowRight className="w-4 h-4 text-text-muted group-hover:text-accent group-hover:translate-x-0.5 transition-all" />
                  </span>
                  <span className="block mt-3 font-semibold text-text-primary">{t.title}</span>
                  <span className="block mt-1 text-sm text-text-secondary">{t.summary}</span>
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
