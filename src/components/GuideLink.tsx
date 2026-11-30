import Link from "next/link";
import type { ReactNode } from "react";
import { BookOpen } from "lucide-react";

/** A small "learn more" link into the guide (/guide/<topic>), for other pages. */
export function GuideLink({ topic, hash, children }: { topic: string; hash?: string; children: ReactNode }) {
  return (
    <Link href={`/guide/${topic}${hash ? `#${hash}` : ""}`} className="inline-flex items-center gap-1 text-xs text-accent hover:underline whitespace-nowrap">
      <BookOpen className="w-3.5 h-3.5" /> {children}
    </Link>
  );
}
