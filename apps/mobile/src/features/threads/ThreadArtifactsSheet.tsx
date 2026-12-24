import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  countThreadArtifactsByKind,
  extractThreadArtifacts,
  filterThreadArtifacts,
  type ThreadArtifactFilter,
  type ThreadArtifactWorkImageInput,
  type ThreadCodeArtifact,
  type ThreadDiagramArtifact,
  type ThreadImageArtifact,
  type ThreadMarkdownArtifact,
} from "@t3tools/client-runtime/thread-artifacts";
import { assetImageCacheKey } from "@t3tools/client-runtime/state/asset-image-cache-key";
import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId, type MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { type Msg, msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import type { FilePreviewItem } from "../../components/ui/FilePreviewModal.types";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { MermaidCodeBlock } from "../../native/MermaidCodeBlock";
import { NativeDraggableMedia } from "../../native/NativeDraggableMedia";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { resolveMobileMediaDragMeta } from "../../native/mediaDragMeta";
import { useAssetUrlState } from "../../state/assets";
import { useProject, useThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { fileRoutePathSegments, resolveWorkspaceFilePath } from "../files/filePath";
import { FileMarkdownPreview, useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { requestThreadMessageJump } from "./threadMessageJump";

export type ThreadArtifactsSheetParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly initialFilter?: ThreadArtifactFilter;
};

type NonImageArtifact = ThreadCodeArtifact | ThreadDiagramArtifact | ThreadMarkdownArtifact;

const FILTER_OPTIONS: ReadonlyArray<{
  readonly id: ThreadArtifactFilter;
  readonly label: string | Msg;
  readonly icon: AppSymbolName;
}> = [
  {
    id: "all",
    label: msg({ context: "artifact browser filter" })`All`,
    icon: "square.grid.2x2",
  },
  { id: "image", label: msg({ context: "artifact browser filter" })`Images`, icon: "photo" },
  {
    id: "code",
    label: msg({ context: "artifact browser filter" })`Code`,
    icon: "chevron.left.forwardslash.chevron.right",
  },
  {
    id: "diagram",
    label: msg({ context: "artifact browser filter" })`Diagrams`,
    icon: "point.3.connected.trianglepath.dotted",
  },
  {
    id: "markdown",
    label: msg({ context: "artifact browser filter" })`Markdown`,
    icon: "doc.richtext",
  },
];

function threadImageArtifactToPreviewItem(artifact: ThreadImageArtifact): FilePreviewItem {
  const source = artifact.source;
  if (source._tag === "direct") {
    return {
      kind: "image",
      name: artifact.title,
      mimeType: artifact.mimeType,
      srcFragment: source.srcFragment || undefined,
      uri: source.uri,
      actionsSource: {
        name: artifact.title,
        mimeType: artifact.mimeType,
        uri: source.uri,
      },
    };
  }
  return {
    kind: "image",
    name: artifact.title,
    mimeType: artifact.mimeType,
    ...(source._tag === "media-file" && source.srcFragment
      ? { srcFragment: source.srcFragment }
      : {}),
    environmentId: source.environmentId,
    resource: source.resource,
    actionsSource: {
      name: artifact.title,
      mimeType: artifact.mimeType,
      environmentId: source.environmentId,
      resource: source.resource,
    },
  };
}

function ImageArtifactTile(props: {
  readonly artifact: ThreadImageArtifact;
  readonly tileSize: number;
  readonly onOpen: () => void;
  readonly onJump?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { artifact, tileSize } = props;
  const source = artifact.source;
  const assetState = useAssetUrlState(
    source._tag === "direct" ? null : source.environmentId,
    source._tag === "direct" ? null : source.resource,
  );
  const uri =
    source._tag === "direct" ? source.uri : assetState._tag === "Success" ? assetState.url : null;
  const cacheKey =
    source._tag === "direct"
      ? source.uri
      : assetImageCacheKey(source.environmentId, source.resource);
  const dragMeta = resolveMobileMediaDragMeta({
    fileName: artifact.title,
    path: source._tag === "media-file" ? source.resource.path : null,
    uri,
  });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={artifact.title}
      onPress={() => {
        void Haptics.selectionAsync();
        props.onOpen();
      }}
      style={{ width: tileSize, height: tileSize }}
      className="overflow-hidden rounded-2xl border border-border bg-card active:opacity-80"
    >
      <NativeDraggableMedia
        uri={uri}
        fileName={dragMeta.fileName}
        mimeType={dragMeta.mimeType}
        dragEnabled={uri !== null}
        cornerRadius={16}
      />
      {uri ? (
        <Image
          source={{ uri, cacheKey }}
          contentFit="cover"
          transition={120}
          style={{ width: "100%", height: "100%" }}
        />
      ) : assetState._tag === "Failure" ? (
        <View className="flex-1 items-center justify-center gap-1.5 p-3">
          <SymbolView name="photo" size={24} tintColorClassName="accent-foreground-muted" />
          <Text numberOfLines={2} className="text-center text-2xs text-foreground-muted">
            {artifact.title}
          </Text>
        </View>
      ) : (
        <View className="flex-1 items-center justify-center bg-subtle">
          <AppActivityIndicator size="small" />
        </View>
      )}
      {props.onJump ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Jump to message`}
          hitSlop={8}
          onPress={(event) => {
            event.stopPropagation();
            void Haptics.selectionAsync();
            props.onJump?.();
          }}
          className="absolute right-2 top-2 size-7 items-center justify-center rounded-full bg-black/60 active:opacity-75"
        >
          <SymbolView name="arrow.up.right" size={12} tintColor="#ffffff" />
        </Pressable>
      ) : null}
      <View pointerEvents="none" className="absolute inset-x-0 bottom-0 bg-black/55 px-2.5 py-1.5">
        <Text numberOfLines={1} className="text-2xs font-t3-medium text-white">
          {artifact.title}
        </Text>
      </View>
    </Pressable>
  );
}

function artifactBadgeMeta(
  artifact: NonImageArtifact,
  gt: ReturnType<typeof useGT>,
): {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly tintColorClassName: string;
} {
  if (artifact.kind === "code") {
    return {
      icon: "chevron.left.forwardslash.chevron.right",
      label: artifact.language || gt({ context: "artifact browser filter" })`Code`,
      pillClassName: "bg-update",
      textClassName: "text-update-foreground",
      tintColorClassName: "accent-info",
    };
  }
  if (artifact.kind === "diagram") {
    return {
      icon: "point.3.connected.trianglepath.dotted",
      label:
        artifact.format === "mermaid"
          ? "Mermaid"
          : artifact.format === "svg"
            ? "SVG"
            : gt({ context: "artifact kind badge" })`Diagram`,
      pillClassName: "bg-adaptive-emerald-500-a12-a16",
      textClassName: "text-adaptive-emerald-700-300",
      tintColorClassName: "accent-success",
    };
  }
  return {
    icon: "doc.richtext",
    label:
      artifact.sourceType === "plan"
        ? gt({ context: "artifact kind badge" })`Plan`
        : gt({ context: "artifact browser filter" })`Markdown`,
    pillClassName: "bg-subtle",
    textClassName: "text-foreground-secondary",
    tintColorClassName: "accent-foreground-muted",
  };
}

const MAX_INLINE_DRAG_CHARS = 256_000;

function inlineArtifactDragPayload(artifact: NonImageArtifact): {
  readonly uri: string;
  readonly fileName: string;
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
      uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
      fileName: /\.svg$/i.test(stem) ? stem : `${stem}.svg`,
      mimeType: "image/svg+xml",
    };
  }
  if (artifact.kind === "markdown") {
    return {
      uri: `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`,
      fileName: /\.(?:md|markdown)$/i.test(stem) ? stem : `${stem}.md`,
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
    uri: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`,
    fileName: /\.[a-z0-9]{1,8}$/i.test(stem) ? stem : `${stem}${ext}`,
    mimeType: "text/plain",
  };
}

function NonImageArtifactCard(props: {
  readonly artifact: NonImageArtifact;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canOpenFile: boolean;
  readonly onInspect: () => void;
  readonly onOpenFile?: (() => void) | undefined;
  readonly onJump?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { artifact } = props;
  const fileAsset = useAssetUrlState(
    artifact.path ? props.environmentId : null,
    artifact.path
      ? {
          _tag: "workspace-file",
          threadId: props.threadId,
          path: artifact.path,
        }
      : null,
  );
  const inlineDrag = artifact.path ? null : inlineArtifactDragPayload(artifact);
  const fileUri = fileAsset._tag === "Success" ? fileAsset.url : null;
  const dragMeta = resolveMobileMediaDragMeta({
    fileName: inlineDrag?.fileName ?? artifact.title,
    path: artifact.path ?? null,
    mimeType: inlineDrag?.mimeType,
    uri: fileUri ?? inlineDrag?.uri ?? null,
  });
  const dragUri = fileUri ?? inlineDrag?.uri ?? null;
  const badge = artifactBadgeMeta(artifact, gt);
  const preview =
    artifact.kind === "code"
      ? artifact.preview
      : artifact.kind === "markdown"
        ? artifact.preview
        : artifact.content?.slice(0, 220);
  const lineCount =
    artifact.kind === "code" || artifact.kind === "markdown" ? artifact.lineCount : undefined;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={artifact.title}
      onPress={() => {
        void Haptics.selectionAsync();
        props.onInspect();
      }}
      className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3 active:opacity-80"
    >
      <NativeDraggableMedia
        uri={dragUri}
        fileName={dragMeta.fileName}
        mimeType={dragMeta.mimeType}
        dragEnabled={dragUri !== null}
        cornerRadius={16}
      />
      <View className="flex-row items-center gap-2">
        <View
          className={cn(
            "flex-row items-center gap-1 rounded-full px-2 py-0.5",
            badge.pillClassName,
          )}
        >
          <SymbolView name={badge.icon} size={11} tintColorClassName={badge.tintColorClassName} />
          <Text className={cn("text-2xs font-t3-medium", badge.textClassName)}>{badge.label}</Text>
        </View>
        {lineCount ? (
          <Text className="text-2xs tabular-nums text-foreground-muted">
            {gt`${{ count: lineCount }} lines`}
          </Text>
        ) : null}
        <View className="flex-1" />
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
      </View>

      <Text
        numberOfLines={2}
        className="text-[15px] font-t3-semibold leading-[20px] text-foreground"
      >
        {artifact.title}
      </Text>

      {artifact.subtitle && artifact.subtitle !== artifact.title ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {artifact.subtitle}
        </Text>
      ) : null}

      {preview ? (
        <View className="rounded-xl bg-subtle px-2.5 py-2">
          <Text
            numberOfLines={3}
            className="font-mono text-2xs leading-[16px] text-foreground-secondary"
          >
            {preview}
          </Text>
        </View>
      ) : null}

      {props.onJump || (props.canOpenFile && props.onOpenFile) ? (
        <View className="mt-0.5 flex-row flex-wrap items-center gap-2">
          {props.onJump ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Jump to message`}
              onPress={(event) => {
                event.stopPropagation();
                void Haptics.selectionAsync();
                props.onJump?.();
              }}
              className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1 active:opacity-75"
            >
              <SymbolView
                name="arrow.up.right"
                size={11}
                tintColorClassName="accent-foreground-secondary"
              />
              <Text className="text-2xs font-t3-medium text-foreground-secondary">
                {gt`Jump to message`}
              </Text>
            </Pressable>
          ) : null}
          {props.canOpenFile && props.onOpenFile ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Open file`}
              onPress={(event) => {
                event.stopPropagation();
                void Haptics.selectionAsync();
                props.onOpenFile?.();
              }}
              className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1 active:opacity-75"
            >
              <SymbolView
                name="doc.text"
                size={11}
                tintColorClassName="accent-foreground-secondary"
              />
              <Text className="text-2xs font-t3-medium text-foreground-secondary">
                {gt`Open file`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}

function WorkspaceArtifactFileBody(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly path: string;
  readonly kind: "code" | "diagram" | "markdown";
  readonly language?: string | undefined;
}) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const relativePath = resolveWorkspaceFilePath(props.workspaceRoot, props.path);
  const canReadFiles = readEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const fileAtom = projectEnvironment.readFile({
    environmentId: props.environmentId,
    input: { cwd: props.workspaceRoot, relativePath },
  });
  const result = useAtomValue(fileAtom);

  if (!canReadFiles) {
    return (
      <View className="p-6">
        <Text className="text-center text-sm text-foreground-muted">
          {gt`File preview is unavailable for this environment.`}
        </Text>
      </View>
    );
  }

  if (AsyncResult.isFailure(result)) {
    return (
      <View className="p-6">
        <Text className="text-center text-sm text-foreground-muted">
          {gt`Could not load file contents.`}
        </Text>
      </View>
    );
  }

  if (!AsyncResult.isSuccess(result)) {
    return (
      <View className="items-center justify-center py-12">
        <AppActivityIndicator size="small" />
      </View>
    );
  }

  const contents = result.value.contents;
  if (props.kind === "markdown") {
    return (
      <FileMarkdownPreview
        cwd={props.workspaceRoot}
        environmentId={props.environmentId}
        markdown={contents}
        relativePath={relativePath}
        threadId={props.threadId}
        contentInsetAdjustmentBehavior="never"
      />
    );
  }
  if (props.kind === "diagram") {
    return (
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ padding: 16 }}
      >
        <MermaidCodeBlock code={contents} textStyle={styles.nativeTextStyle} />
      </ScrollView>
    );
  }

  const fenced = `\`\`\`${props.language || "text"}\n${contents}\n\`\`\``;
  return (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ padding: 16 }}
    >
      <SelectableMarkdownText markdown={fenced} textStyle={styles.nativeTextStyle} />
    </ScrollView>
  );
}

function ArtifactDetailViewer(props: {
  readonly artifacts: ReadonlyArray<NonImageArtifact>;
  readonly index: number;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onJump: (messageId: MessageId) => void;
  readonly onOpenFile: (filePath: string) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const styles = useMarkdownPreviewStyles();
  const artifact = props.artifacts[props.index];
  if (!artifact) return null;

  const hasPrev = props.index > 0;
  const hasNext = props.index < props.artifacts.length - 1;
  const inlineCopyText =
    artifact.kind === "code"
      ? artifact.code
      : artifact.kind === "diagram"
        ? artifact.content
        : artifact.content;
  const filePath = artifact.path;

  return (
    <ScreenContent>
      <SheetHeader
        title={artifact.title}
        subtitle={`${props.index + 1} / ${props.artifacts.length}`}
        onClose={props.onClose}
      />

      <View className="flex-1 bg-sheet" style={{ paddingTop: barOverlap }}>
        {/* Toolbar: back + stepping + quick actions */}
        <View className="flex-row items-center justify-between gap-2 border-b border-border px-4 py-2">
          <View className="flex-row items-center gap-1.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Back to artifacts`}
              hitSlop={8}
              onPress={props.onBack}
              className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1.5 active:opacity-75"
            >
              <SymbolView name="chevron.left" size={12} tintColorClassName="accent-foreground" />
              <Text className="text-xs font-t3-medium text-foreground">
                {gt({ context: "artifact browser filter" })`All`}
              </Text>
            </Pressable>
            {props.artifacts.length > 1 ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Previous artifact`}
                  disabled={!hasPrev}
                  onPress={() => {
                    if (!hasPrev) return;
                    void Haptics.selectionAsync();
                    props.onChangeIndex(props.index - 1);
                  }}
                  className={cn(
                    "size-8 items-center justify-center rounded-full bg-subtle",
                    !hasPrev && "opacity-35",
                  )}
                >
                  <SymbolView
                    name="chevron.left"
                    size={13}
                    tintColorClassName="accent-foreground"
                  />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Next artifact`}
                  disabled={!hasNext}
                  onPress={() => {
                    if (!hasNext) return;
                    void Haptics.selectionAsync();
                    props.onChangeIndex(props.index + 1);
                  }}
                  className={cn(
                    "size-8 items-center justify-center rounded-full bg-subtle",
                    !hasNext && "opacity-35",
                  )}
                >
                  <SymbolView
                    name="chevron.right"
                    size={13}
                    tintColorClassName="accent-foreground"
                  />
                </Pressable>
              </>
            ) : null}
          </View>

          <View className="flex-row items-center gap-1.5">
            {inlineCopyText ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt({ context: "verb, copies the code" })`Copy`}
                onPress={() => copyTextWithHaptic(inlineCopyText)}
                className="size-8 items-center justify-center rounded-full bg-subtle active:opacity-75"
              >
                <SymbolView name="doc.on.doc" size={13} tintColorClassName="accent-foreground" />
              </Pressable>
            ) : null}
            {filePath && props.workspaceRoot ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Open file`}
                onPress={() => props.onOpenFile(filePath)}
                className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1.5 active:opacity-75"
              >
                <SymbolView name="doc.text" size={12} tintColorClassName="accent-foreground" />
                <Text className="text-xs font-t3-medium text-foreground">{gt`Open file`}</Text>
              </Pressable>
            ) : null}
            {artifact.messageId ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Jump to message`}
                onPress={() => props.onJump(artifact.messageId!)}
                className="flex-row items-center gap-1 rounded-full bg-primary px-2.5 py-1.5 active:opacity-80"
              >
                <SymbolView
                  name="arrow.up.right"
                  size={12}
                  tintColorClassName="accent-primary-foreground"
                />
                <Text className="text-xs font-t3-semibold text-primary-foreground">{gt`Jump`}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Body */}
        {artifact.kind === "code" && artifact.code ? (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={{
              padding: 16,
              paddingBottom: Math.max(insets.bottom, 20) + 16,
            }}
          >
            <SelectableMarkdownText
              markdown={`\`\`\`${artifact.language || "text"}\n${artifact.code}\n\`\`\``}
              textStyle={styles.nativeTextStyle}
            />
          </ScrollView>
        ) : artifact.kind === "diagram" && artifact.content ? (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={{
              padding: 16,
              paddingBottom: Math.max(insets.bottom, 20) + 16,
            }}
          >
            {artifact.format === "mermaid" ? (
              <MermaidCodeBlock code={artifact.content} textStyle={styles.nativeTextStyle} />
            ) : (
              <SelectableMarkdownText
                markdown={`\`\`\`${artifact.language || "text"}\n${artifact.content}\n\`\`\``}
                textStyle={styles.nativeTextStyle}
              />
            )}
          </ScrollView>
        ) : artifact.kind === "markdown" && artifact.content ? (
          props.workspaceRoot ? (
            <FileMarkdownPreview
              cwd={props.workspaceRoot}
              environmentId={props.environmentId}
              markdown={artifact.content}
              relativePath={artifact.path ?? artifact.title}
              threadId={props.threadId}
              contentInsetAdjustmentBehavior="never"
            />
          ) : (
            <ScrollView
              className="flex-1"
              contentInsetAdjustmentBehavior="never"
              contentContainerStyle={{
                padding: 16,
                paddingBottom: Math.max(insets.bottom, 20) + 16,
              }}
            >
              <SelectableMarkdownText
                markdown={artifact.content}
                textStyle={styles.nativeTextStyle}
              />
            </ScrollView>
          )
        ) : filePath && props.workspaceRoot ? (
          <WorkspaceArtifactFileBody
            environmentId={props.environmentId}
            threadId={props.threadId}
            workspaceRoot={props.workspaceRoot}
            path={filePath}
            kind={artifact.kind}
            language={artifact.kind === "code" ? artifact.language : undefined}
          />
        ) : (
          <View className="flex-1 items-center justify-center p-6">
            <Text className="text-center text-sm text-foreground-muted">
              {gt`Preview unavailable for this artifact.`}
            </Text>
          </View>
        )}
      </View>
    </ScreenContent>
  );
}

export function ThreadArtifactsSheet({ route }: StaticScreenProps<ThreadArtifactsSheetParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const { width: windowWidth } = useWindowDimensions();

  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const threadRef: ScopedThreadRef = { environmentId, threadId };

  const shell = useThreadShell(threadRef);
  const project = useProject(
    shell ? { environmentId: shell.environmentId, projectId: shell.projectId } : null,
  );
  const projection = useAtomValue(environmentThreadDetails.threadAtom(threadRef));
  const visibleTurnItems = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(threadRef));
  const workspaceRoot = shell?.worktreePath ?? project?.workspaceRoot ?? null;

  const [filter, setFilter] = useState<ThreadArtifactFilter>(route.params.initialFilter ?? "all");
  const [query, setQuery] = useState("");
  const [expandedImage, setExpandedImage] = useState<FilePreviewSource | null>(null);
  const [inspectedNonImageId, setInspectedNonImageId] = useState<string | null>(null);

  const workImages: ThreadArtifactWorkImageInput[] = [];
  for (const projected of visibleTurnItems) {
    const item = projected.item;
    const outputImages = turnItemOutputImages(item);
    const viewedImagePath =
      item.type === "dynamic_tool" && typeof item.viewedImagePath === "string"
        ? item.viewedImagePath
        : null;
    if (outputImages.length > 0 || viewedImagePath) {
      const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
      workImages.push({
        id: item.id,
        createdAt,
        ...(viewedImagePath ? { viewedImagePath } : {}),
        ...(outputImages.length > 0 ? { outputImages } : {}),
      });
    }
  }

  const artifacts = extractThreadArtifacts({
    environmentId,
    threadId,
    workspaceRoot,
    messages: (projection?.projection.messages ?? []).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      createdAt: DateTime.formatIso(message.createdAt),
      attachments: message.attachments,
    })),
    workImages,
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
  const filteredImageItems = filteredImages.map(threadImageArtifactToPreviewItem);

  const handleJumpToMessage = (messageId: MessageId) => {
    requestThreadMessageJump(scopedThreadKey(environmentId, threadId), messageId);
    navigation.goBack();
  };

  const handleOpenFile = (filePath: string) => {
    if (!workspaceRoot) return;
    const resolved = resolveWorkspaceFilePath(workspaceRoot, filePath);
    navigation.goBack();
    navigation.navigate("ThreadFile", {
      environmentId: String(environmentId),
      threadId: String(threadId),
      path: fileRoutePathSegments(resolved),
    });
  };

  const inspectedIndex =
    inspectedNonImageId === null
      ? -1
      : filteredNonImages.findIndex((item) => item.id === inspectedNonImageId);

  if (inspectedIndex >= 0) {
    return (
      <ArtifactDetailViewer
        artifacts={filteredNonImages}
        index={inspectedIndex}
        environmentId={environmentId}
        threadId={threadId}
        workspaceRoot={workspaceRoot}
        onChangeIndex={(nextIdx) => {
          const next = filteredNonImages[nextIdx];
          if (next) setInspectedNonImageId(next.id);
        }}
        onBack={() => setInspectedNonImageId(null)}
        onClose={() => navigation.goBack()}
        onJump={handleJumpToMessage}
        onOpenFile={handleOpenFile}
      />
    );
  }

  const columns = windowWidth >= 680 ? 3 : 2;
  const gridGap = 10;
  const horizontalPadding = 16;
  const tileSize = Math.floor(
    (Math.min(windowWidth, 880) - horizontalPadding * 2 - gridGap * (columns - 1)) / columns,
  );

  return (
    <ScreenContent>
      <SheetHeader title={gt`Artifacts & Media`} onClose={() => navigation.goBack()} />

      <View className="flex-1 bg-sheet" style={{ paddingTop: barOverlap }}>
        {/* Filter pills + search box */}
        <View className="gap-2.5 border-b border-border px-4 pb-3 pt-1">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="flex-row items-center gap-2"
          >
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.id;
              const count = counts[option.id];
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setFilter(option.id);
                  }}
                  className={cn(
                    "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5",
                    active
                      ? "border-primary bg-primary"
                      : "border-border bg-card active:opacity-80",
                  )}
                >
                  <SymbolView
                    name={option.icon}
                    size={12}
                    tintColorClassName={
                      active ? "accent-primary-foreground" : "accent-foreground-secondary"
                    }
                  />
                  <Text
                    className={cn(
                      "text-xs font-t3-medium",
                      active ? "text-primary-foreground" : "text-foreground",
                    )}
                  >
                    {m(option.label)}
                  </Text>
                  <Text
                    className={cn(
                      "text-2xs tabular-nums",
                      active ? "text-primary-foreground/80" : "text-foreground-muted",
                    )}
                  >
                    {count}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View className="flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
            <SymbolView
              name="magnifyingglass"
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={gt`Filter by filename, language, or text…`}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
              className="min-w-0 flex-1 p-0 text-sm text-foreground"
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Clear filter`}
                hitSlop={8}
                onPress={() => setQuery("")}
              >
                <SymbolView
                  name="xmark.circle.fill"
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            ) : null}
          </View>
        </View>

        {filtered.length === 0 ? (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              paddingHorizontal: 24,
              paddingBottom: Math.max(insets.bottom, 18) + 18,
            }}
          >
            <Text className="text-center text-sm text-foreground-muted">
              {artifacts.length === 0
                ? gt`No images, code, diagrams, or Markdown artifacts in this chat yet.`
                : gt`No artifacts match this filter.`}
            </Text>
          </ScrollView>
        ) : (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            showsVerticalScrollIndicator
            keyboardDismissMode="on-drag"
            contentContainerClassName="gap-4 px-4 pt-3"
            contentContainerStyle={{
              paddingBottom: Math.max(insets.bottom, 20) + 16,
            }}
          >
            {filteredImages.length > 0 ? (
              <View className="gap-2">
                {filter === "all" ? (
                  <Text className="text-xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
                    {gt`Images (${{ count: filteredImages.length }})`}
                  </Text>
                ) : null}
                <View className="flex-row flex-wrap" style={{ gap: gridGap }}>
                  {filteredImages.map((artifact, index) => {
                    const previewItem = filteredImageItems[index];
                    if (!previewItem) return null;
                    return (
                      <ImageArtifactTile
                        key={artifact.id}
                        artifact={artifact}
                        tileSize={tileSize}
                        onOpen={() => {
                          setExpandedImage({
                            ...previewItem,
                            gallery: filteredImageItems,
                          });
                        }}
                        onJump={
                          artifact.messageId
                            ? () => handleJumpToMessage(artifact.messageId!)
                            : undefined
                        }
                      />
                    );
                  })}
                </View>
              </View>
            ) : null}

            {filteredNonImages.length > 0 ? (
              <View className="gap-2.5">
                {filter === "all" && filteredImages.length > 0 ? (
                  <Text className="text-xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
                    {gt`Code, Diagrams & Markdown (${{ count: filteredNonImages.length }})`}
                  </Text>
                ) : null}
                {filteredNonImages.map((artifact) => (
                  <NonImageArtifactCard
                    key={artifact.id}
                    artifact={artifact}
                    environmentId={environmentId}
                    threadId={threadId}
                    canOpenFile={Boolean(artifact.path && workspaceRoot)}
                    onInspect={() => setInspectedNonImageId(artifact.id)}
                    onOpenFile={
                      artifact.path && workspaceRoot
                        ? () => handleOpenFile(artifact.path!)
                        : undefined
                    }
                    onJump={
                      artifact.messageId
                        ? () => handleJumpToMessage(artifact.messageId!)
                        : undefined
                    }
                  />
                ))}
              </View>
            ) : null}
          </ScrollView>
        )}
      </View>

      <FilePreviewModal source={expandedImage} onRequestClose={() => setExpandedImage(null)} />
    </ScreenContent>
  );
}
