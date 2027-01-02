import {
  collectProvenanceFileSpans,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenancePrimaryPrompt,
  shortProvenanceSha,
} from "@t3tools/client-runtime/provenance";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Provenance } from "@t3tools/contracts/provenance";
import { Link, useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { AudioLinesIcon, ExternalLinkIcon, GitCommitHorizontalIcon, HistoryIcon, MessagesSquareIcon } from "lucide-react";

import { useOpenLink } from "~/browser/useOpenLink";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { readThreadShell } from "~/state/entities";
import { provenanceEnvironment } from "~/state/provenance";
import { useEnvironmentQuery } from "~/state/query";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

export interface FileProvenanceButtonProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly compact?: boolean | undefined;
}

function ProvenanceEntryCard(props: {
  readonly entry: Provenance;
  readonly relativePath: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const openLink = useOpenLink(props.threadRef);
  const sha = shortProvenanceSha(props.entry.commitSha);
  const spans = collectProvenanceFileSpans(props.entry, props.relativePath);
  const spanSummary = formatProvenanceSummarySpans(spans);
  const promptText = provenancePrimaryPrompt(props.entry);
  const lineageLabel = provenanceLineageLabel(props.entry);

  const rootTarget = parseProvenanceThreadTarget(
    props.entry.rootThreadLink,
    props.environmentId,
    props.entry.rootThreadId,
  );
  const rootEnvId = EnvironmentId.make(rootTarget.environmentId ?? props.environmentId);
  const rootThreadId = ThreadId.make(rootTarget.threadId);
  const rootRef: ScopedThreadRef = { environmentId: rootEnvId, threadId: rootThreadId };

  const workerTarget =
    props.entry.threadLink !== props.entry.rootThreadLink
      ? parseProvenanceThreadTarget(
          props.entry.threadLink,
          props.environmentId,
          props.entry.threadId,
        )
      : null;
  const workerRef: ScopedThreadRef | null =
    workerTarget === null
      ? null
      : {
          environmentId: EnvironmentId.make(workerTarget.environmentId ?? props.environmentId),
          threadId: ThreadId.make(workerTarget.threadId),
        };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
        <span
          dir="ltr"
          className="inline-flex items-center gap-1 rounded bg-background/80 px-1.5 py-0.5 font-mono text-foreground"
        >
          <GitCommitHorizontalIcon className="size-3 text-muted-foreground" />
          {sha ?? <T>Uncommitted turn</T>}
        </span>
        {spanSummary ? (
          <span
            dir="ltr"
            className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-muted-foreground"
          >
            {spanSummary}
          </span>
        ) : null}
        {props.entry.model ? (
          <span dir="ltr" className="truncate font-mono text-muted-foreground">
            {props.entry.model}
          </span>
        ) : null}
      </div>

      {props.entry.kind === "commit" && props.entry.commitSubject ? (
        <p dir="auto" className="line-clamp-2 font-medium text-foreground">
          {props.entry.commitSubject}
        </p>
      ) : null}

      {promptText ? (
        <blockquote
          dir="auto"
          className="line-clamp-4 border-l-2 border-border pl-2 text-xs leading-relaxed text-foreground/90"
        >
          {promptText}
        </blockquote>
      ) : null}

      {lineageLabel ? (
        <p dir="auto" className="truncate text-2xs text-muted-foreground">
          {lineageLabel}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: rootRef.environmentId, threadId: rootRef.threadId }}
          onClick={(event) => {
            const shell = readThreadShell(rootRef);
            if (shell?.lineage.sideChat !== true || event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                resolveThreadOpenRoute(rootRef, shell, view !== window),
              ),
            });
          }}
          className="inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium text-primary hover:underline"
        >
          <MessagesSquareIcon className="size-3 shrink-0" />
          <span
            dir={textDirection(props.entry.ancestorChain[0]?.title ?? "")}
            className="truncate"
          >
            {props.entry.ancestorChain[0]?.title || gt`Originating thread`}
          </span>
        </Link>
        {workerRef ? (
          <Link
            to="/$environmentId/$threadId"
            params={{ environmentId: workerRef.environmentId, threadId: workerRef.threadId }}
            onClick={(event) => {
              const shell = readThreadShell(workerRef);
              if (shell?.lineage.sideChat !== true || event.button !== 0) return;
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(
                  resolveThreadOpenRoute(workerRef, shell, view !== window),
                ),
              });
            }}
            className="inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:text-foreground hover:underline"
          >
            <span className="truncate">
              <T>Worker thread</T>
            </span>
          </Link>
        ) : null}
      </div>

      {props.entry.tandemMoments.length > 0 ? (
        <div className="flex flex-col gap-1 border-t border-border/50 pt-1.5">
          {props.entry.tandemMoments.slice(0, 3).map((moment) => (
            <button
              key={moment.url}
              type="button"
              onClick={(event) => {
                void openLink(moment.url, { event });
              }}
              className="group flex flex-col gap-0.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-background/80"
            >
              <span className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
                <AudioLinesIcon className="size-3 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate">
                  {moment.title || gt`Tandem recording`}
                </span>
                <span dir="ltr" className="shrink-0 font-mono text-muted-foreground">
                  {formatProvenanceTimestamp(moment.timestampSec)}
                </span>
                <ExternalLinkIcon className="size-2.5 shrink-0 text-muted-foreground opacity-70 group-hover:opacity-100" />
              </span>
              {moment.excerpt ? (
                <span dir="auto" className="line-clamp-2 text-2xs text-muted-foreground">
                  {moment.excerpt}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function FileProvenanceButton(props: FileProvenanceButtonProps) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    provenanceEnvironment.lookup({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        relativePath: props.relativePath,
        limit: 12,
      },
    }),
  );

  const entries = query.data?.entries ?? [];
  if (entries.length === 0) {
    return null;
  }

  const label = gt`Why this exists`;
  const count = entries.length;

  return (
    <Popover>
      <SharedTooltipTrigger
        label={label}
        render={
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size={props.compact ? "icon-micro" : "icon-xs"}
                aria-label={label}
                onClick={(event) => {
                  event.stopPropagation();
                }}
              />
            }
          />
        }
      >
        <HistoryIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <PopoverPopup width="md" align="end" padding="compact">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
            <PopoverTitle>{label}</PopoverTitle>
            <span className="text-2xs text-muted-foreground">
              {gt`${plural({ count }, { one: part`${{ count }} record`, other: part`${{ count }} records` })}`}
            </span>
          </div>
          <div className="flex max-h-96 flex-col gap-2 overflow-y-auto pr-0.5">
            {entries.map((entry) => (
              <ProvenanceEntryCard
                key={entry.id}
                entry={entry}
                relativePath={props.relativePath}
                environmentId={props.environmentId}
                threadRef={props.threadRef}
              />
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
