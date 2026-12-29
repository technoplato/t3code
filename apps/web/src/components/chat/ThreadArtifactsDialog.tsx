import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  countThreadArtifactsByKind,
  filterThreadArtifacts,
  type ThreadArtifactFilter,
  type ThreadCodeArtifact,
  type ThreadDiagramArtifact,
  type ThreadImageArtifact,
  type ThreadMarkdownArtifact,
} from "@t3tools/client-runtime/thread-artifacts";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Code2Icon,
  CopyIcon,
  FileCode2Icon,
  FileTextIcon,
  GitForkIcon,
  ImageIcon,
  LayersIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useNativeMediaDrag } from "~/useNativeMediaDrag";
import {
  useProject,
  useThreadProjection,
  useThreadShell,
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import ChatMarkdown from "../ChatMarkdown";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openExpandedImagePreview } from "./ExpandedImageDialog";
import { MermaidDiagram } from "./MermaidDiagram";
import {
  closeThreadArtifactsDialog,
  openThreadArtifactsDialog,
  threadArtifactsDialogAtom,
  type ThreadArtifactsDialogRequest,
} from "./threadArtifactsDialogState";
import {
  buildThreadArtifactsAndGallery,
  threadImageArtifactToExpandedItem,
} from "./threadImageGallery";

type NonImageArtifact = ThreadCodeArtifact | ThreadDiagramArtifact | ThreadMarkdownArtifact;

const FILTER_OPTIONS: ReadonlyArray<{
  readonly id: ThreadArtifactFilter;
  readonly label: string | Msg;
}> = [
  { id: "all", label: msg({ context: "artifact browser filter" })`All` },
  { id: "image", label: msg({ context: "artifact browser filter" })`Images` },
  { id: "code", label: msg({ context: "artifact browser filter" })`Code` },
  { id: "diagram", label: msg({ context: "artifact browser filter" })`Diagrams` },
  { id: "markdown", label: msg({ context: "artifact browser filter" })`Markdown` },
];

function resolveRelativePath(workspaceRoot: string, rawPath: string): string {
  const normalizedRoot = workspaceRoot.replace(/\/+$/, "");
  if (rawPath === normalizedRoot) return "";
  if (rawPath.startsWith(`${normalizedRoot}/`)) {
    return rawPath.slice(normalizedRoot.length + 1);
  }
  return rawPath.replace(/^\/+/, "");
}

export function ThreadArtifactsHeaderButton({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Artifacts & Media`}
            onClick={() => openThreadArtifactsDialog(threadRef)}
          />
        }
      >
        <LayersIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <T>Artifacts & Media</T>
      </TooltipPopup>
    </Tooltip>
  );
}

export function ThreadArtifactsDialogHost() {
  const request = useAtomValue(threadArtifactsDialogAtom);
  if (request === null) return null;
  return (
    <ThreadArtifactsDialog
      key={`${request.threadRef.environmentId}:${request.threadRef.threadId}:${request.initialFilter ?? "all"}`}
      request={request}
      onClose={closeThreadArtifactsDialog}
    />
  );
}

const MAX_INLINE_DRAG_CHARS = 256_000;

function inlineArtifactDragPayload(artifact: NonImageArtifact): {
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
} | null {
  const text =
    artifact.kind === "code"
      ? artifact.code
      : artifact.kind === "diagram"
        ? artifact.content
        : artifact.content;
  if (!text || text.length > MAX_INLINE_DRAG_CHARS) return null;
  const stem =
    artifact.title
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "artifact";
  if (artifact.kind === "diagram" && artifact.format === "svg") {
    return {
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
      filename: /\.svg$/i.test(stem) ? stem : `${stem}.svg`,
      mimeType: "image/svg+xml",
    };
  }
  if (artifact.kind === "markdown") {
    return {
      url: `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`,
      filename: /\.(?:md|markdown)$/i.test(stem) ? stem : `${stem}.md`,
      mimeType: "text/markdown",
    };
  }
  const ext =
    artifact.kind === "diagram" && artifact.format === "mermaid"
      ? ".mmd"
      : artifact.kind === "code" && artifact.language && /^[a-z0-9]{1,8}$/i.test(artifact.language)
        ? `.${artifact.language.toLowerCase()}`
        : ".txt";
  return {
    url: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`,
    filename: /\.[a-z0-9]{1,8}$/i.test(stem) ? stem : `${stem}${ext}`,
    mimeType: "text/plain",
  };
}

function NonImageArtifactRow({
  artifact,
  threadRef,
  selected,
  onSelect,
}: {
  readonly artifact: NonImageArtifact;
  readonly threadRef: ScopedThreadRef;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const assetState = useAssetUrlState(
    artifact.path ? threadRef.environmentId : null,
    artifact.path
      ? {
          _tag: "workspace-file",
          threadId: threadRef.threadId,
          path: artifact.path,
        }
      : null,
  );
  const inlineDrag = artifact.path ? null : inlineArtifactDragPayload(artifact);
  const fileUrl = assetState._tag === "Success" ? assetState.url : null;
  const dragProps = useNativeMediaDrag({
    environmentId: artifact.path ? threadRef.environmentId : null,
    path: artifact.path ?? null,
    url: fileUrl ?? inlineDrag?.url ?? null,
    filename: inlineDrag?.filename ?? artifact.title,
    mimeType: inlineDrag?.mimeType,
    enabled: Boolean(artifact.path || fileUrl || inlineDrag),
  });
  const Icon =
    artifact.kind === "code" ? Code2Icon : artifact.kind === "diagram" ? GitForkIcon : FileTextIcon;
  return (
    <button
      type="button"
      draggable={dragProps.draggable}
      onPointerDown={dragProps.onPointerDown}
      onDragStart={dragProps.onDragStart}
      onClick={onSelect}
      className={cn(
        "w-full cursor-pointer rounded-xl border px-3 py-2.5 text-left transition-colors",
        selected ? "border-primary/60 bg-primary/8" : "border-border/70 bg-card hover:bg-muted/50",
      )}
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" />
        <span className="font-medium uppercase">
          {artifact.kind === "code"
            ? artifact.language || "code"
            : artifact.kind === "diagram"
              ? artifact.format
              : artifact.sourceType === "plan"
                ? gt({ context: "artifact kind badge" })`Plan`
                : "markdown"}
        </span>
        {(artifact.kind === "code" || artifact.kind === "markdown") && artifact.lineCount ? (
          <span className="ml-auto tabular-nums">{gt`${{ count: artifact.lineCount }} lines`}</span>
        ) : null}
      </div>
      <p className="mt-1 truncate text-xs font-medium text-foreground">{artifact.title}</p>
      {artifact.subtitle && artifact.subtitle !== artifact.title ? (
        <p className="truncate text-2xs text-muted-foreground">{artifact.subtitle}</p>
      ) : null}
    </button>
  );
}

function ImageArtifactCard({
  artifact,
  onOpen,
  onJump,
}: {
  readonly artifact: ThreadImageArtifact;
  readonly onOpen: () => void;
  readonly onJump?: (() => void) | undefined;
}) {
  const gt = useGT();
  const source = artifact.source;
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
  const dragPath = source._tag === "media-file" ? source.resource.path : null;
  const dragProps = useNativeMediaDrag({
    environmentId: source._tag === "direct" ? null : source.environmentId,
    path: dragPath,
    url: src,
    filename: artifact.title,
    enabled: Boolean(src || dragPath),
  });

  return (
    <div className="group relative aspect-square overflow-hidden rounded-xl border border-border/80 bg-muted/40">
      <button
        type="button"
        onClick={onOpen}
        draggable={dragProps.draggable}
        onPointerDown={dragProps.onPointerDown}
        onDragStart={dragProps.onDragStart}
        className="flex size-full cursor-pointer items-center justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        aria-label={artifact.title}
      >
        {src ? (
          <img
            src={src}
            alt={artifact.title}
            loading="lazy"
            draggable={false}
            className="size-full object-cover transition-transform duration-150 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex flex-col items-center gap-1.5 px-3 text-center text-muted-foreground">
            <ImageIcon className="size-5 opacity-60" />
            <span className="line-clamp-2 text-2xs">{artifact.title}</span>
          </div>
        )}
      </button>
      {onJump ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={onJump}
                aria-label={gt`Jump to message`}
                className="absolute right-2 top-2 inline-flex size-6 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100 focus-visible:opacity-100"
              />
            }
          >
            <ArrowUpRightIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top">{gt`Jump to message`}</TooltipPopup>
        </Tooltip>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/45 to-transparent px-2.5 pb-1.5 pt-4">
        <p className="truncate text-2xs font-medium text-white">{artifact.title}</p>
      </div>
    </div>
  );
}

function WorkspaceArtifactFilePreview({
  threadRef,
  workspaceRoot,
  path,
  kind,
  language,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly kind: "code" | "diagram" | "markdown";
  readonly language?: string | undefined;
}) {
  const gt = useGT();
  const canReadFiles = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const relativePath = resolveRelativePath(workspaceRoot, path);
  const fileAtom = canReadFiles
    ? getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, relativePath)
    : getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, null);
  const result = useAtomValue(fileAtom);

  if (!canReadFiles) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {gt`File preview is unavailable for this environment.`}
      </p>
    );
  }
  if (AsyncResult.isFailure(result)) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {gt`Could not load file contents.`}
      </p>
    );
  }
  if (!AsyncResult.isSuccess(result)) {
    return <p className="py-8 text-center text-sm text-muted-foreground">{gt`Loading file…`}</p>;
  }

  const contents = result.value.contents;
  if (kind === "markdown") {
    return <ChatMarkdown text={contents} cwd={workspaceRoot} threadRef={threadRef} />;
  }
  if (kind === "diagram") {
    return (
      <MermaidDiagram
        source={contents}
        onExpand={(imageUrl) =>
          openExpandedImagePreview(scopedThreadKey(threadRef), {
            images: [{ src: imageUrl, name: path, mimeType: "image/svg+xml" }],
            index: 0,
          })
        }
      />
    );
  }
  return (
    <ChatMarkdown
      text={`\`\`\`${language || "text"}\n${contents}\n\`\`\``}
      cwd={workspaceRoot}
      threadRef={threadRef}
    />
  );
}

function ArtifactPreviewPane({
  artifact,
  index,
  total,
  threadRef,
  workspaceRoot,
  onPrev,
  onNext,
  onJump,
  onOpenFile,
}: {
  readonly artifact: NonImageArtifact;
  readonly index: number;
  readonly total: number;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onJump?: (() => void) | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const copyText =
    artifact.kind === "code"
      ? artifact.code
      : artifact.kind === "diagram"
        ? artifact.content
        : artifact.content;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              disabled={index <= 0}
              aria-label={gt`Previous artifact`}
              onClick={onPrev}
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <span className="px-1 text-xs tabular-nums text-muted-foreground">
              {index + 1} / {total}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              disabled={index >= total - 1}
              aria-label={gt`Next artifact`}
              onClick={onNext}
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">{artifact.title}</p>
            {artifact.subtitle && artifact.subtitle !== artifact.title ? (
              <p className="truncate text-xs text-muted-foreground">{artifact.subtitle}</p>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {copyText ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => copyToClipboard(copyText, undefined)}
            >
              {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
              <span>{isCopied ? gt`Copied` : gt({ context: "verb, copies the code" })`Copy`}</span>
            </Button>
          ) : null}
          {artifact.path && workspaceRoot && onOpenFile ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onOpenFile(artifact.path!)}
            >
              <FileCode2Icon className="size-3.5" />
              <span>{gt`Open file`}</span>
            </Button>
          ) : null}
          {onJump ? (
            <Button type="button" size="xs" variant="default" onClick={onJump}>
              <ArrowUpRightIcon className="size-3.5" />
              <span>{gt`Jump to message`}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {artifact.kind === "code" && artifact.code ? (
          <ChatMarkdown
            text={`\`\`\`${artifact.language || "text"}\n${artifact.code}\n\`\`\``}
            cwd={workspaceRoot ?? undefined}
            threadRef={threadRef}
          />
        ) : artifact.kind === "diagram" && artifact.content ? (
          artifact.format === "mermaid" ? (
            <MermaidDiagram
              source={artifact.content}
              onExpand={(imageUrl) =>
                openExpandedImagePreview(scopedThreadKey(threadRef), {
                  images: [{ src: imageUrl, name: artifact.title, mimeType: "image/svg+xml" }],
                  index: 0,
                })
              }
            />
          ) : (
            <ChatMarkdown
              text={`\`\`\`${artifact.language || "text"}\n${artifact.content}\n\`\`\``}
              cwd={workspaceRoot ?? undefined}
              threadRef={threadRef}
            />
          )
        ) : artifact.kind === "markdown" && artifact.content ? (
          <ChatMarkdown
            text={artifact.content}
            cwd={workspaceRoot ?? undefined}
            threadRef={threadRef}
          />
        ) : artifact.path && workspaceRoot ? (
          <WorkspaceArtifactFilePreview
            threadRef={threadRef}
            workspaceRoot={workspaceRoot}
            path={artifact.path}
            kind={artifact.kind}
            language={artifact.kind === "code" ? artifact.language : undefined}
          />
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {gt`Preview unavailable for this artifact.`}
          </p>
        )}
      </div>
    </div>
  );
}

function ThreadArtifactsDialog({
  request,
  onClose,
}: {
  readonly request: ThreadArtifactsDialogRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { threadRef } = request;
  const threadKey = scopedThreadKey(threadRef);
  const shell = useThreadShell(threadRef);
  const project = useProject(
    shell ? { environmentId: shell.environmentId, projectId: shell.projectId } : null,
  );
  const projection = useThreadProjection(threadRef);
  const visibleTurnItems = useThreadVisibleTurnItems(threadRef);
  const workspaceRoot = shell?.worktreePath ?? project?.workspaceRoot ?? null;

  const [filter, setFilter] = useState<ThreadArtifactFilter>(request.initialFilter ?? "all");
  const [query, setQuery] = useState("");
  const [selectedNonImageId, setSelectedNonImageId] = useState<string | null>(null);

  const turnItems = visibleTurnItems.map((entry) => entry.item);
  const { artifacts } = buildThreadArtifactsAndGallery({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    workspaceRoot,
    messages: (projection?.projection.messages ?? []).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      createdAt: DateTime.formatIso(message.createdAt),
      attachments: message.attachments,
    })),
    turnItems,
    plans: (projection?.projection.plans ?? []).flatMap((plan) =>
      plan.kind === "proposed_plan"
        ? [
            {
              id: plan.id,
              markdown: plan.markdown,
              createdAt: DateTime.formatIso(projection!.projection.updatedAt),
            },
          ]
        : [],
    ),
  });

  const counts = countThreadArtifactsByKind(artifacts);
  const filtered = filterThreadArtifacts(artifacts, { filter, query });
  const filteredImages = filtered.filter(
    (item): item is ThreadImageArtifact => item.kind === "image",
  );
  const filteredNonImages = filtered.filter(
    (item): item is NonImageArtifact => item.kind !== "image",
  );
  const filteredExpandedImages = filteredImages.map((artifact) =>
    threadImageArtifactToExpandedItem(artifact),
  );

  const selectedIndex =
    selectedNonImageId === null
      ? filteredNonImages.length > 0
        ? 0
        : -1
      : filteredNonImages.findIndex((item) => item.id === selectedNonImageId);
  const effectiveSelectedIndex =
    selectedIndex >= 0 ? selectedIndex : filteredNonImages.length > 0 ? 0 : -1;
  const activeArtifact =
    effectiveSelectedIndex >= 0 ? (filteredNonImages[effectiveSelectedIndex] ?? null) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for Left/Right artifact stepping while dialog is open
  useEffect(() => {
    if (filteredNonImages.length <= 1 || filter === "image") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (event.key === "ArrowLeft" && effectiveSelectedIndex > 0) {
        event.preventDefault();
        const prev = filteredNonImages[effectiveSelectedIndex - 1];
        if (prev) setSelectedNonImageId(prev.id);
      } else if (
        event.key === "ArrowRight" &&
        effectiveSelectedIndex >= 0 &&
        effectiveSelectedIndex < filteredNonImages.length - 1
      ) {
        event.preventDefault();
        const next = filteredNonImages[effectiveSelectedIndex + 1];
        if (next) setSelectedNonImageId(next.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effectiveSelectedIndex, filter, filteredNonImages]);

  const handleJump = (messageId: MessageId) => {
    requestThreadMessageJump(threadKey, messageId);
    onClose();
  };

  const handleOpenFile = (filePath: string) => {
    if (!workspaceRoot) return;
    useRightPanelStore.getState().openFile(threadRef, resolveRelativePath(workspaceRoot, filePath));
    onClose();
  };

  const showSplitNonImage = filter !== "image" && filteredNonImages.length > 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="flex h-[82vh] max-w-5xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <LayersIcon className="size-4 text-muted-foreground" />
              <span>{gt`Artifacts & Media`}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal tabular-nums text-muted-foreground">
                {artifacts.length}
              </span>
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {gt`Browse images, code blocks, diagrams, and Markdown files from this conversation.`}
          </DialogDescription>
        </DialogHeader>

        {/* Filter bar + search */}
        <div className="flex flex-wrap items-center gap-2 border-y border-border/70 px-6 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(option.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted/60",
                  )}
                >
                  <span>{m(option.label)}</span>
                  <span
                    className={cn(
                      "tabular-nums text-2xs",
                      active ? "text-primary-foreground/80" : "text-muted-foreground",
                    )}
                  >
                    {counts[option.id]}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="ml-auto flex min-w-[200px] flex-1 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 py-1 sm:max-w-xs">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={gt`Filter by filename, language, or text…`}
              aria-label={gt`Filter by filename, language, or text…`}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label={gt`Clear filter`}
                onClick={() => setQuery("")}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Body */}
        {filtered.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
            {artifacts.length === 0
              ? gt`No images, code, diagrams, or Markdown artifacts in this chat yet.`
              : gt`No artifacts match this filter.`}
          </div>
        ) : filter === "image" ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {filteredImages.map((artifact, index) => (
                <ImageArtifactCard
                  key={artifact.id}
                  artifact={artifact}
                  onOpen={() => {
                    openExpandedImagePreview(threadKey, {
                      images: filteredExpandedImages,
                      index,
                    });
                  }}
                  onJump={artifact.messageId ? () => handleJump(artifact.messageId!) : undefined}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* Left column: Images grid (when in All) + artifact list */}
            <div
              className={cn(
                "min-h-0 overflow-y-auto border-b border-border/70 p-4 md:border-b-0 md:border-r",
                showSplitNonImage ? "md:w-[340px] md:shrink-0" : "flex-1",
              )}
            >
              {filteredImages.length > 0 ? (
                <div className="mb-4">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {gt`Images (${{ count: filteredImages.length }})`}
                  </p>
                  <div
                    className={cn(
                      "grid gap-2.5",
                      showSplitNonImage
                        ? "grid-cols-2"
                        : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4",
                    )}
                  >
                    {filteredImages.map((artifact, index) => (
                      <ImageArtifactCard
                        key={artifact.id}
                        artifact={artifact}
                        onOpen={() => {
                          openExpandedImagePreview(threadKey, {
                            images: filteredExpandedImages,
                            index,
                          });
                        }}
                        onJump={
                          artifact.messageId ? () => handleJump(artifact.messageId!) : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              {filteredNonImages.length > 0 ? (
                <div className="space-y-1.5">
                  {filteredImages.length > 0 ? (
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {gt`Code, Diagrams & Markdown (${{ count: filteredNonImages.length }})`}
                    </p>
                  ) : null}
                  {filteredNonImages.map((artifact, index) => (
                    <NonImageArtifactRow
                      key={artifact.id}
                      artifact={artifact}
                      threadRef={threadRef}
                      selected={index === effectiveSelectedIndex}
                      onSelect={() => setSelectedNonImageId(artifact.id)}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            {/* Right column: live rendered artifact preview */}
            {showSplitNonImage && activeArtifact ? (
              <ArtifactPreviewPane
                artifact={activeArtifact}
                index={effectiveSelectedIndex}
                total={filteredNonImages.length}
                threadRef={threadRef}
                workspaceRoot={workspaceRoot}
                onPrev={() => {
                  const prev = filteredNonImages[effectiveSelectedIndex - 1];
                  if (prev) setSelectedNonImageId(prev.id);
                }}
                onNext={() => {
                  const next = filteredNonImages[effectiveSelectedIndex + 1];
                  if (next) setSelectedNonImageId(next.id);
                }}
                onJump={
                  activeArtifact.messageId ? () => handleJump(activeArtifact.messageId!) : undefined
                }
                onOpenFile={workspaceRoot ? handleOpenFile : undefined}
              />
            ) : null}
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}
