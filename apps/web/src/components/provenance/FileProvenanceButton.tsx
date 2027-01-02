import {
  collectProvenanceFileSpans,
  formatProvenanceDisplayText,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenanceMaskSeed,
  provenancePrimaryPrompt,
  safeProvenanceMoments,
  shortProvenanceSha,
} from "@t3tools/client-runtime/provenance";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Provenance } from "@t3tools/contracts/provenance";
import { Link, useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import {
  AudioLinesIcon,
  ExternalLinkIcon,
  GitCommitHorizontalIcon,
  HistoryIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { EntityMaskBadge } from "~/components/EntityMaskBadge";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { openLinkedThreadRead, resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { readThreadShell } from "~/state/entities";
import { useEnvironmentLabel } from "~/state/environments";
import { useLinkedThreadOpen } from "~/state/linkedThreadView";
import { useLinkedEnvironmentLabel } from "~/state/peerLinks";
import { provenanceEnvironment } from "~/state/provenance";
import { useEnvironmentQuery } from "~/state/query";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

export interface DiffProvenanceContextValue {
  readonly enabled: boolean;
  readonly primaryCwd: string | undefined;
  readonly paths: ReadonlySet<string>;
}

const EMPTY_PROVENANCE_PATHS: ReadonlySet<string> = new Set();

const DiffProvenanceContext = createContext<DiffProvenanceContextValue>({
  enabled: false,
  primaryCwd: undefined,
  paths: EMPTY_PROVENANCE_PATHS,
});

export function useDiffProvenanceContext(): DiffProvenanceContextValue {
  return useContext(DiffProvenanceContext);
}

/**
 * Runs a single batch `provenance.files` query for a DiffPanel's visible files so individual file
 * headers never fan out per-file RPCs on mount.
 */
export function DiffProvenanceProvider(props: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId | undefined;
  readonly cwd: string | undefined;
  readonly files: ReadonlyArray<{ readonly filePath: string }>;
  readonly children: ReactNode;
}) {
  const relativePaths = Array.from(
    new Set(props.files.map((file) => file.filePath).filter((filePath) => filePath.length > 0)),
  )
    .toSorted()
    .slice(0, 500);
  const query = useEnvironmentQuery(
    props.enabled &&
      props.environmentId !== undefined &&
      props.cwd !== undefined &&
      relativePaths.length > 0
      ? provenanceEnvironment.files({
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            relativePaths,
          },
        })
      : null,
  );
  const paths = query.data?.paths ? new Set(query.data.paths) : EMPTY_PROVENANCE_PATHS;

  return (
    <DiffProvenanceContext.Provider
      value={{
        enabled: props.enabled,
        primaryCwd: props.cwd,
        paths,
      }}
    >
      {props.children}
    </DiffProvenanceContext.Provider>
  );
}

export interface FileProvenanceButtonProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly compact?: boolean | undefined;
  /**
   * When true (used in multi-file DiffPanel headers after a single batch presence check),
   * skips eager per-file `provenance.lookup` on mount and fetches full entries only when the
   * user opens the popover.
   */
  readonly lazy?: boolean | undefined;
}

function ProvenanceThreadAction(props: {
  readonly viaEnvironmentId: EnvironmentId;
  readonly link: string;
  readonly fallbackThreadId: string;
  readonly maskSeed: string;
  readonly label: ReactNode;
  readonly title: string | null;
  readonly primary?: boolean | undefined;
  readonly threadRef: ScopedThreadRef | null | undefined;
}) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const target = parseProvenanceThreadTarget(
    props.link,
    props.viaEnvironmentId,
    props.fallbackThreadId,
  );
  const targetEnvId =
    target === null ? null : EnvironmentId.make(target.environmentId ?? props.viaEnvironmentId);
  const targetThreadId = target === null ? null : ThreadId.make(target.threadId);
  const openMode = useLinkedThreadOpen(props.viaEnvironmentId, targetEnvId);
  const ownLabel = useEnvironmentLabel(targetEnvId);
  const linkedLabel = useLinkedEnvironmentLabel(
    targetEnvId !== null && openMode === "linked" ? props.viaEnvironmentId : null,
    targetEnvId ?? props.viaEnvironmentId,
  );

  const toneClass = props.primary
    ? "font-medium text-primary"
    : "text-muted-foreground hover:text-foreground";
  const labelDir = props.title !== null ? textDirection(props.title) : undefined;

  if (targetEnvId === null || targetThreadId === null) {
    return (
      <span className="inline-flex max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-2xs text-muted-foreground">
        {props.primary ? <MessagesSquareIcon className="size-3 shrink-0" /> : null}
        <EntityMaskBadge entityKey={props.maskSeed} size="xs" decorative />
        <span dir={labelDir} className="truncate">
          {props.label}
        </span>
      </span>
    );
  }

  const targetRef: ScopedThreadRef = {
    environmentId: targetEnvId,
    threadId: targetThreadId,
  };

  if (openMode === "linked") {
    return (
      <button
        type="button"
        onClick={() => {
          openLinkedThreadRead({
            panelRef: props.threadRef ?? null,
            target: {
              viaEnvironmentId: props.viaEnvironmentId,
              environmentId: targetEnvId,
              threadId: targetThreadId,
              label: ownLabel ?? linkedLabel ?? String(targetEnvId),
              title: props.title,
            },
            intent: "primary",
            navigate,
          });
        }}
        className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-2xs hover:underline ${toneClass}`}
      >
        {props.primary ? <MessagesSquareIcon className="size-3 shrink-0" /> : null}
        <span dir={labelDir} className="truncate">
          {props.label}
        </span>
      </button>
    );
  }

  return (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: targetRef.environmentId, threadId: targetRef.threadId }}
      onClick={(event) => {
        const shell = readThreadShell(targetRef);
        if (shell?.lineage.sideChat !== true || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(resolveThreadOpenRoute(targetRef, shell, view !== window)),
        });
      }}
      className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-2xs hover:underline ${toneClass}`}
    >
      {props.primary ? <MessagesSquareIcon className="size-3 shrink-0" /> : null}
      <span dir={labelDir} className="truncate">
        {props.label}
      </span>
    </Link>
  );
}

function ProvenanceEntryCard(props: {
  readonly entry: Provenance;
  readonly relativePath: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const openLink = useOpenLink(props.threadRef);
  const maskSeed = provenanceMaskSeed(props.entry);
  const sha = shortProvenanceSha(props.entry.commitSha);
  const spans = collectProvenanceFileSpans(props.entry, props.relativePath);
  const spanSummary = formatProvenanceSummarySpans(spans);
  const commitSubject =
    props.entry.kind === "commit"
      ? formatProvenanceDisplayText(props.entry.commitSubject, maskSeed)
      : null;
  const promptText = provenancePrimaryPrompt(props.entry);
  const lineageLabel = provenanceLineageLabel(props.entry);
  const hasSeparateWorker = props.entry.threadId !== props.entry.rootThreadId;
  const safeMoments = safeProvenanceMoments(props.entry, 3);
  const rawRootTitle = formatProvenanceDisplayText(props.entry.ancestorChain[0]?.title, maskSeed);
  const rootLabel = rawRootTitle || gt`Originating thread`;
  const rootTitle = rawRootTitle ?? "";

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

      {commitSubject ? (
        <p dir="auto" className="line-clamp-2 font-medium text-foreground">
          {commitSubject}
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
        <ProvenanceThreadAction
          viaEnvironmentId={props.environmentId}
          link={props.entry.rootThreadLink}
          fallbackThreadId={String(props.entry.rootThreadId)}
          maskSeed={maskSeed}
          label={rootLabel}
          title={rootTitle}
          primary
          threadRef={props.threadRef}
        />
        {hasSeparateWorker ? (
          <ProvenanceThreadAction
            viaEnvironmentId={props.environmentId}
            link={props.entry.threadLink}
            fallbackThreadId={String(props.entry.threadId)}
            maskSeed={`${maskSeed}:worker`}
            label={<T>Worker thread</T>}
            title={null}
            threadRef={props.threadRef}
          />
        ) : null}
      </div>

      {safeMoments.length > 0 ? (
        <div className="flex flex-col gap-1 border-t border-border/50 pt-1.5">
          {safeMoments.map(({ moment, safeUrl, key }) => (
            <button
              key={key}
              type="button"
              onClick={(event) => {
                void openLink(safeUrl, { event }).catch(() => undefined);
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
  const [open, setOpen] = useState(false);
  const shouldFetch = props.lazy !== true || open;
  const query = useEnvironmentQuery(
    shouldFetch
      ? provenanceEnvironment.lookup({
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            relativePath: props.relativePath,
            limit: 12,
          },
        })
      : null,
  );

  const entries = query.data?.entries ?? [];
  if (props.lazy !== true && entries.length === 0) {
    return null;
  }

  const label = gt`Why this exists`;
  const count = entries.length;
  const isLoadingEntries = shouldFetch && query.isPending && entries.length === 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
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
            {count > 0 ? (
              <span className="text-2xs text-muted-foreground">
                {gt`${plural({ count }, { one: part`${{ count }} record`, other: part`${{ count }} records` })}`}
              </span>
            ) : null}
          </div>
          {isLoadingEntries ? (
            <div className="flex items-center justify-center py-4 text-muted-foreground">
              <Spinner size="sm" />
            </div>
          ) : (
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
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
