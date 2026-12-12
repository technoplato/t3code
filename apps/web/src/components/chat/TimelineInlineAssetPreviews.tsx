import { useAtomValue } from "@effect/atom-react";
import {
  extractInlinePreviewLinks,
  type InlineImagePreviewLink,
  type InlineMarkdownPreviewLink,
  type InlinePdfPreviewLink,
} from "@t3tools/client-runtime/thread-artifacts";
import { AuthFilesystemReadScope, type ScopedThreadRef } from "@t3tools/contracts";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { ExternalLinkIcon, FileTextIcon, ImageIcon } from "lucide-react";
import { memo, use, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentScope } from "~/state/session";
import ChatMarkdown from "../ChatMarkdown";
import { BrowserDocumentFrame } from "../files/BrowserDocumentFrame";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import { TimelineRowCtx } from "./timelineRowContext";

function resolveRelativePath(workspaceRoot: string, rawPath: string): string {
  const normalizedRoot = workspaceRoot.replace(/\/+$/, "");
  if (rawPath === normalizedRoot) return "";
  if (rawPath.startsWith(`${normalizedRoot}/`)) {
    return rawPath.slice(normalizedRoot.length + 1);
  }
  return rawPath.replace(/^\/+/, "");
}

function InlineImagePreviewCard({ link }: { readonly link: InlineImagePreviewLink }) {
  const ctx = use(TimelineRowCtx);
  const source = link.source;
  const assetState = useAssetUrlState(
    source._tag === "direct" ? null : source.environmentId,
    source._tag === "direct" ? null : source.resource,
  );
  const src =
    source._tag === "direct"
      ? `${source.uri}${source.srcFragment}`
      : assetState._tag === "Success"
        ? assetState.url
        : null;
  const isGif = link.mimeType === "image/gif";

  if (source._tag !== "direct" && assetState._tag === "Failure") {
    return null;
  }

  return (
    <div className="max-w-xl overflow-hidden rounded-xl border border-border/80 bg-card/70">
      <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
        <ImageIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate font-medium text-foreground/90">{link.title}</span>
        {isGif ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-3xs font-semibold uppercase text-muted-foreground">
            GIF
          </span>
        ) : null}
      </div>
      <button
        type="button"
        disabled={!src}
        onClick={() => {
          if (!src) return;
          ctx.onImageExpand({
            images: [
              {
                src,
                name: link.title,
                mimeType: link.mimeType,
                actionsSource: {
                  kind: "image",
                  name: link.title,
                  src,
                  ...(source._tag === "media-file"
                    ? {
                        asset: {
                          environmentId: source.environmentId,
                          resource: source.resource,
                        },
                      }
                    : {}),
                },
              },
            ],
            index: 0,
          });
        }}
        className="flex w-full cursor-pointer items-center justify-center bg-muted/30 p-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {src ? (
          <img
            src={src}
            alt={link.title}
            loading="lazy"
            className="max-h-[340px] w-auto max-w-full rounded-lg object-contain"
          />
        ) : (
          <div className="h-32 w-full animate-pulse rounded-lg bg-muted/50" />
        )}
      </button>
    </div>
  );
}

function InlinePdfPreviewCard({
  link,
  threadRef,
  workspaceRoot,
}: {
  readonly link: InlinePdfPreviewLink;
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const assetState = useAssetUrlState(
    link.resource ? ctx.activeThreadEnvironmentId : null,
    link.resource ?? null,
  );
  const url = link.resource
    ? assetState._tag === "Success"
      ? assetState.url
      : null
    : (link.directUrl ?? null);

  if (link.resource && assetState._tag === "Failure") {
    return null;
  }

  return (
    <div className="max-w-xl overflow-hidden rounded-xl border border-border/80 bg-card/70">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5">
        <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-3xs font-semibold uppercase text-destructive">
          PDF
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {link.title}
        </span>
        {link.path && threadRef && workspaceRoot ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              useRightPanelStore
                .getState()
                .openFile(threadRef, resolveRelativePath(workspaceRoot, link.path!))
            }
          >
            <span>{gt("Open")}</span>
          </Button>
        ) : url ? (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <span>{gt("Open")}</span>
            <ExternalLinkIcon className="size-3" />
          </a>
        ) : null}
      </div>
      {url ? (
        <div className="flex h-[320px] w-full flex-col overflow-hidden bg-white">
          <BrowserDocumentFrame
            src={url}
            documentKey={url}
            documentId={link.id}
            title={link.title}
            pdf
            threadRef={threadRef ?? undefined}
          />
        </div>
      ) : (
        <div className="h-[180px] w-full animate-pulse bg-muted/40" />
      )}
    </div>
  );
}

function InlineMarkdownPreviewCard({
  link,
  threadRef,
  workspaceRoot,
}: {
  readonly link: InlineMarkdownPreviewLink;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const canReadFiles = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const relativePath = resolveRelativePath(workspaceRoot, link.path);
  const fileAtom = canReadFiles
    ? getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, relativePath)
    : getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, null);
  const result = useAtomValue(fileAtom);

  if (!canReadFiles || AsyncResult.isFailure(result)) {
    return null;
  }

  const contents = AsyncResult.isSuccess(result)
    ? maskMarkdownFrontmatter(result.value.contents).trim()
    : null;

  return (
    <div className="max-w-2xl overflow-hidden rounded-xl border border-border/80 bg-card/70">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5">
        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {link.title}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => useRightPanelStore.getState().openFile(threadRef, relativePath)}
        >
          <span>{gt("Open file")}</span>
        </Button>
      </div>
      {contents === null ? (
        <div className="px-3 py-4 text-xs text-muted-foreground">{gt("Loading preview…")}</div>
      ) : contents.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted-foreground">{gt("Empty document")}</div>
      ) : (
        <>
          <div
            className={cn(
              "relative px-3.5 py-2.5 text-sm",
              !expanded && "max-h-52 overflow-hidden",
            )}
            style={
              !expanded
                ? {
                    WebkitMaskImage:
                      "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
                    maskImage: "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
                  }
                : undefined
            }
          >
            <ChatMarkdown text={contents} cwd={workspaceRoot} threadRef={threadRef} />
          </div>
          <div className="flex items-center justify-between border-t border-border/60 bg-muted/25 px-3 py-1">
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {expanded ? gt("Show less") : gt("Expand preview")}
            </button>
            <button
              type="button"
              onClick={() => useRightPanelStore.getState().openFile(threadRef, relativePath)}
              className="cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              {gt("Open file")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export const TimelineInlineAssetPreviews = memo(function TimelineInlineAssetPreviews({
  markdown,
}: {
  readonly markdown: string;
}) {
  const ctx = use(TimelineRowCtx);
  const links =
    ctx.expandInlineAssetsByDefault && markdown
      ? extractInlinePreviewLinks(markdown, {
          environmentId: ctx.activeThreadEnvironmentId,
          threadId: ctx.threadRef?.threadId,
          workspaceRoot: ctx.markdownCwd ?? ctx.workspaceRoot,
        })
      : [];

  if (links.length === 0) return null;

  const workspaceRoot = ctx.markdownCwd ?? ctx.workspaceRoot;

  return (
    <div className="mt-2.5 flex flex-col gap-2.5">
      {links.map((link) => {
        if (link.kind === "image") {
          return <InlineImagePreviewCard key={link.id} link={link} />;
        }
        if (link.kind === "pdf") {
          return (
            <InlinePdfPreviewCard
              key={link.id}
              link={link}
              threadRef={ctx.threadRef}
              workspaceRoot={workspaceRoot}
            />
          );
        }
        if (!ctx.threadRef || !workspaceRoot) return null;
        return (
          <InlineMarkdownPreviewCard
            key={link.id}
            link={link}
            threadRef={ctx.threadRef}
            workspaceRoot={workspaceRoot}
          />
        );
      })}
    </div>
  );
});
