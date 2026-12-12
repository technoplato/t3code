import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  extractInlinePreviewLinks,
  type InlineImagePreviewLink,
  type InlineMarkdownPreviewLink,
  type InlinePdfPreviewLink,
} from "@t3tools/client-runtime/thread-artifacts";
import { AuthFilesystemReadScope, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { AsyncResult } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { NativePdfThumbnail } from "../../native/NativePdfThumbnail";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useAssetUrlState } from "../../state/assets";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { fileRoutePathSegments, resolveWorkspaceFilePath } from "../files/filePath";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { ThreadMarkdownImage, ThreadMarkdownImageView } from "./ThreadMarkdownImage";

const COMPRESSED_MARKDOWN_MAX_HEIGHT = 196;

function InlineLinkedImagePreview(props: {
  readonly link: InlineImagePreviewLink;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const { link } = props;
  const isGif = link.mimeType === "image/gif";
  const format = link.mimeType === "image/svg+xml" ? ("svg" as const) : undefined;

  return (
    <View className="gap-1">
      <View className="flex-row items-center gap-1.5 px-0.5">
        <SymbolView name="photo" size={12} tintColorClassName="accent-foreground-muted" />
        <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground-muted">
          {link.title}
        </Text>
        {isGif ? (
          <View className="rounded bg-subtle px-1.5 py-0.5">
            <Text className="text-[10px] font-t3-semibold uppercase text-foreground-secondary">
              GIF
            </Text>
          </View>
        ) : null}
      </View>
      {link.source._tag === "media-file" ? (
        <ThreadMarkdownImage
          environmentId={link.source.environmentId}
          resource={link.source.resource}
          srcFragment={link.source.srcFragment || undefined}
          alt={link.title}
          actionsSource={{
            name: link.title,
            mimeType: link.mimeType,
            environmentId: link.source.environmentId,
            resource: link.source.resource,
          }}
          onPressPreview={props.onPressPreview}
        />
      ) : (
        <ThreadMarkdownImageView
          uri={link.source.uri}
          sourceKey={link.id}
          unavailable={false}
          alt={link.title}
          format={format}
          actionsSource={{
            name: link.title,
            mimeType: link.mimeType,
            uri: link.source.uri,
          }}
          onPressPreview={props.onPressPreview}
        />
      )}
    </View>
  );
}

function InlineLinkedPdfPreview(props: {
  readonly link: InlinePdfPreviewLink;
  readonly environmentId: EnvironmentId;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const { link } = props;
  const assetState = useAssetUrlState(
    link.resource ? props.environmentId : null,
    link.resource ?? null,
  );
  const uri = link.resource
    ? assetState._tag === "Success"
      ? assetState.url
      : null
    : (link.directUrl ?? null);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);

  const handleOpen = () => {
    void Haptics.selectionAsync();
    if (link.resource) {
      props.onPressPreview({
        kind: "pdf",
        name: link.title,
        mimeType: "application/pdf",
        environmentId: props.environmentId,
        resource: link.resource,
      });
    } else if (link.directUrl) {
      props.onPressPreview({
        kind: "pdf",
        name: link.title,
        mimeType: "application/pdf",
        uri: link.directUrl,
      });
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={link.title}
      onPress={handleOpen}
      className="overflow-hidden rounded-2xl border border-border bg-card active:opacity-85"
    >
      <View className="flex-row items-center gap-2 border-b border-border/70 px-3 py-2">
        <View className="rounded bg-danger/15 px-1.5 py-0.5">
          <Text className="text-[10px] font-t3-bold uppercase text-danger-foreground">PDF</Text>
        </View>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs font-t3-semibold text-foreground">
          {link.title}
        </Text>
        {pageCount && pageCount > 0 ? (
          <Text className="text-2xs tabular-nums text-foreground-muted">
            {pageCount === 1 ? gt("1 page") : gt("{count} pages", { count: pageCount })}
          </Text>
        ) : null}
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      </View>

      {Platform.OS === "ios" && uri && !renderFailed ? (
        <View className="h-[220px] w-full bg-subtle/50 p-2">
          <NativePdfThumbnail
            uri={uri}
            style={{ width: "100%", height: "100%", borderRadius: 8 }}
            onPdfStatus={({ nativeEvent }) => {
              if (nativeEvent.status === "loaded" && nativeEvent.pageCount > 0) {
                setPageCount(nativeEvent.pageCount);
              } else if (nativeEvent.status === "error") {
                setRenderFailed(true);
              }
            }}
          />
        </View>
      ) : assetState._tag === "Loading" && link.resource ? (
        <View className="h-[100px] items-center justify-center bg-subtle/40">
          <AppActivityIndicator size="small" />
        </View>
      ) : (
        <View className="flex-row items-center gap-2.5 px-3 py-3">
          <SymbolView name="doc.text" size={20} tintColorClassName="accent-foreground-muted" />
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="text-xs text-foreground-secondary">
              {link.subtitle ?? link.title}
            </Text>
            <Text className="text-2xs text-foreground-muted">{gt("Tap to view PDF")}</Text>
          </View>
        </View>
      )}
    </Pressable>
  );
}

function InlineLinkedMarkdownPreview(props: {
  readonly link: InlineMarkdownPreviewLink;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const styles = useMarkdownPreviewStyles();
  const [expandedFull, setExpandedFull] = useState(false);

  const relativePath = resolveWorkspaceFilePath(props.workspaceRoot, props.link.path);
  const canReadFiles = readEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const fileResult = useAtomValue(
    projectEnvironment.readFile({
      environmentId: props.environmentId,
      input: { cwd: props.workspaceRoot, relativePath },
    }),
  );

  if (!canReadFiles) return null;

  const openFile = () => {
    void Haptics.selectionAsync();
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(relativePath),
    });
  };

  if (AsyncResult.isFailure(fileResult)) {
    return null;
  }

  const loadedContents = AsyncResult.isSuccess(fileResult)
    ? maskMarkdownFrontmatter(fileResult.value.contents).trim()
    : null;
  const previewMarkdown =
    loadedContents && !expandedFull && loadedContents.length > 1600
      ? `${loadedContents.slice(0, 1600)}…`
      : loadedContents;

  return (
    <View className="overflow-hidden rounded-2xl border border-border bg-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.link.title}
        onPress={openFile}
        className="flex-row items-center gap-2 border-b border-border/70 px-3 py-2 active:opacity-75"
      >
        <SymbolView name="doc.richtext" size={13} tintColorClassName="accent-foreground-muted" />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs font-t3-semibold text-foreground">
          {props.link.title}
        </Text>
        <Text className="text-2xs font-t3-medium text-foreground-muted">{gt("Open")}</Text>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      </Pressable>

      {previewMarkdown === null ? (
        <View className="items-center justify-center py-6">
          <AppActivityIndicator size="small" />
        </View>
      ) : previewMarkdown.length === 0 ? (
        <View className="px-3 py-3">
          <Text className="text-xs text-foreground-muted">{gt("Empty document")}</Text>
        </View>
      ) : (
        <View>
          <View
            className={cn("px-3 py-2.5", !expandedFull && "overflow-hidden")}
            style={!expandedFull ? { maxHeight: COMPRESSED_MARKDOWN_MAX_HEIGHT } : undefined}
          >
            <SelectableMarkdownText
              markdown={previewMarkdown}
              textStyle={styles.nativeTextStyle}
              onLinkPress={(href) => {
                void tryOpenExternalUrl(href, "markdown-link");
              }}
            />
          </View>
          <View className="flex-row items-center justify-between border-t border-border/60 bg-subtle/40 px-3 py-1.5">
            <Pressable
              accessibilityRole="button"
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync();
                setExpandedFull((value) => !value);
              }}
              className="py-0.5 active:opacity-70"
            >
              <Text className="text-2xs font-t3-medium text-foreground-secondary">
                {expandedFull ? gt("Show less") : gt("Expand preview")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              hitSlop={6}
              onPress={openFile}
              className="py-0.5 active:opacity-70"
            >
              <Text className="text-2xs font-t3-medium text-primary">{gt("Open file")}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

export function ThreadInlineAssetPreviews(props: {
  readonly markdown: string;
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  if (!props.enabled || !props.markdown) return null;

  const links = extractInlinePreviewLinks(props.markdown, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: props.workspaceRoot,
  });

  if (links.length === 0) return null;

  return (
    <View className="mt-2.5 gap-2.5">
      {links.map((link) => {
        if (link.kind === "image") {
          return (
            <InlineLinkedImagePreview
              key={link.id}
              link={link}
              onPressPreview={props.onPressPreview}
            />
          );
        }
        if (link.kind === "pdf") {
          return (
            <InlineLinkedPdfPreview
              key={link.id}
              link={link}
              environmentId={props.environmentId}
              onPressPreview={props.onPressPreview}
            />
          );
        }
        if (!props.workspaceRoot) return null;
        return (
          <InlineLinkedMarkdownPreview
            key={link.id}
            link={link}
            environmentId={props.environmentId}
            threadId={props.threadId}
            workspaceRoot={props.workspaceRoot}
          />
        );
      })}
    </View>
  );
}
