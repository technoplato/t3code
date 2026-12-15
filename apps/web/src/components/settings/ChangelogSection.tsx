import { CUSTOM_CHANGELOG, type ChangelogChangeKind } from "@t3tools/shared/customChangelog";
import { type Msg, msg, useMessages } from "gt-react";

import { cn } from "../../lib/utils";

const CHANGE_KIND_LABELS: Record<ChangelogChangeKind, string | Msg> = {
  added: msg({ context: "changelog badge" })`Added`,
  improved: msg({ context: "changelog badge" })`Improved`,
  fixed: msg({ context: "changelog badge" })`Fixed`,
};

const CHANGE_KIND_STYLES: Record<ChangelogChangeKind, string> = {
  added: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  improved: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  fixed: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
};

export function ChangelogEntriesList() {
  const messages = useMessages();
  return (
    <div className="flex flex-col divide-y divide-border/70">
      {CUSTOM_CHANGELOG.map((release) => (
        <div key={release.id} className="flex flex-col gap-2.5 px-4 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium text-foreground">{release.title}</h3>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {release.date}
            </span>
          </div>
          <ul className="flex flex-col gap-2">
            {release.changes.map((change) => (
              <li
                key={`${release.id}:${change.kind}:${change.summary}`}
                className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"
              >
                <span
                  className={cn(
                    "mt-0.5 inline-flex shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium tracking-tight",
                    CHANGE_KIND_STYLES[change.kind],
                  )}
                >
                  {messages(CHANGE_KIND_LABELS[change.kind])}
                </span>
                <span className="min-w-0 flex-1 text-foreground/85">{change.summary}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
