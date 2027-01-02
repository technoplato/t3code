import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { buildFileDragAssetResource } from "@t3tools/client-runtime/media-actions";
import { pdfAssetCacheKey, pdfExternalUrlCacheKey } from "@t3tools/client-runtime/pdf-download";
import {
  disambiguateInlinePreviewLabels,
  extractInlinePreviewLinks,
  extractMarkdownThumbnailPreview,
  type InlineImagePreviewLink,
  type InlineMarkdownPreviewLink,
  type InlinePdfPreviewLink,
  type InlinePreviewDisplayLabel,
} from "@t3tools/client-runtime/thread-artifacts";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { NativeDraggableMedia } from "../../native/NativeDraggableMedia";
import { NativePdfThumbnail } from "../../native/NativePdfThumbnail";
import { resolveMobileMediaDragMeta } from "../../native/mediaDragMeta";
import { useAssetUrlState } from "../../state/assets";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { fileRoutePathSegments, resolveWorkspaceFilePath } from "../files/filePath";

const RAIL_VISIBLE_CAP = 6;
const TILE_WIDTH = 148;
const TILE_HEIGHT = 128;
const THUMB_HEIGHT = 84;
const CAPTION_HEIGHT = 44;
const RAIL_GAP = 8;

function TileCaption(props: { readonly label: InlinePreviewDisplayLabel }) {
  return (
    <View
      style={{ height: CAPTION_HEIGHT }}
      className="justify-center border-t border-border/60 px-2 py-1"
    >
      <View className="flex-row items-baseline">
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className="min-w-0 shrink text-xs font-t3-medium text-foreground"
        >
          {props.label.stem}
        </Text>
        {props.label.ext ? (
          <Text numberOfLines={1} className="shrink-0 text-xs font-t3-medium text-foreground">
            {props.label.ext}
          </Text>
        ) : null}
      </View>
      <Text numberOfLines={1} className="mt-0.5 text-2xs text-foreground-muted">
        {props.label.context}
      </Text>
    </View>
  );
}

function InlineImageThumbnailTile(props: {
  readonly link: InlineImagePreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const navigation = useNavigation();
  const [imgFailed, setImgFailed] = useState(false);
  const { link, label } = props;
  const source = link.source;
  const assetState = useAssetUrlState(
    source._tag === "direct" ? null : source.environmentId,
    source._tag === "direct" ? null : source.resource,
  );
  const uri =
    source._tag === "direct" ? source.uri : assetState._tag === "Success" ? assetState.url : null;
  const failed = (source._tag !== "direct" && assetState._tag === "Failure") || imgFailed;
  const isGif = link.mimeType === "image/gif";
  const isSvg = link.mimeType === "image/svg+xml";

  const handlePress = () => {
    void Haptics.selectionAsync();
    if (!failed && uri) {
      if (source._tag === "media-file") {
        props.onPressPreview({
          kind: "image",
          name: link.title,
          mimeType: link.mimeType,
          environmentId: source.environmentId,
          resource: source.resource,
        });
      } else {
        props.onPressPreview({
          kind: "image",
          name: link.title,
          mimeType: link.mimeType,
          uri: source.uri,
        });
      }
      return;
    }
    if (link.path && props.workspaceRoot) {
      const relativePath = resolveWorkspaceFilePath(props.workspaceRoot, link.path);
      navigation.navigate("ThreadFile", {
        environmentId: String(props.environmentId),
        threadId: String(props.threadId),
        path: fileRoutePathSegments(relativePath),
      });
    }
  };

  const canPress = (!failed && uri !== null) || Boolean(link.path && props.workspaceRoot);
  const dragMeta = resolveMobileMediaDragMeta({
    fileName: label.fullName,
    path: link.path,
    mimeType: link.mimeType,
    uri,
  });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label.fullPath}
      disabled={!canPress}
      onPress={handlePress}
      style={{ width: TILE_WIDTH, height: TILE_HEIGHT }}
      className="overflow-hidden rounded-xl border border-border bg-card active:opacity-80"
    >
      <NativeDraggableMedia
        uri={uri}
        fileName={dragMeta.fileName}
        mimeType={dragMeta.mimeType}
        dragEnabled={!failed && uri !== null}
        cornerRadius={12}
      />
      <View
        style={{ height: THUMB_HEIGHT }}
        className="relative w-full overflow-hidden bg-subtle/50"
      >
        {failed ? (
          <View className="flex-1 items-center justify-center bg-subtle/70">
            <SymbolView name="photo" size={18} tintColorClassName="accent-foreground-muted" />
          </View>
        ) : uri ? (
          <Image
            source={{ uri }}
            contentFit={isSvg ? "contain" : "cover"}
            contentPosition={isSvg ? "center" : "top"}
            autoplay={!isGif}
            onError={() => setImgFailed(true)}
            style={
              isSvg
                ? { width: "100%", height: "100%", padding: 8 }
                : { width: "100%", height: "100%" }
            }
          />
        ) : (
          <View className="flex-1 bg-subtle/60" />
        )}
        {isGif && !failed ? (
          <View className="absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5">
            <Text className="text-[9px] font-t3-bold uppercase text-white">GIF</Text>
          </View>
        ) : null}
      </View>
      <TileCaption label={label} />
    </Pressable>
  );
}

function InlinePdfThumbnailTile(props: {
  readonly link: InlinePdfPreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly environmentId: EnvironmentId;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const { link, label } = props;
  const assetState = useAssetUrlState(
    link.resource ? props.environmentId : null,
    link.resource ?? null,
  );
  const uri = link.resource
    ? assetState._tag === "Success"
      ? assetState.url
      : null
    : (link.directUrl ?? null);
  const fileRevision =
    link.resource && assetState._tag === "Success" ? assetState.fileRevision : undefined;
  const cacheKey = link.resource
    ? pdfAssetCacheKey(props.environmentId, link.resource, fileRevision)
    : link.directUrl
      ? pdfExternalUrlCacheKey(link.directUrl)
      : undefined;
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);

  const handleOpen = () => {
    void Haptics.selectionAsync();
    if (link.resource) {
      const hasFreshUrl =
        assetState._tag === "Success" && assetState.expiresAt > Date.now() + 60_000;
      props.onPressPreview({
        kind: "pdf",
        name: link.title,
        mimeType: "application/pdf",
        environmentId: props.environmentId,
        resource: link.resource,
        ...(cacheKey ? { cacheKey } : {}),
        ...(fileRevision ? { fileRevision } : {}),
        ...(hasFreshUrl && cacheKey ? { resolvedUri: assetState.url } : {}),
      });
    } else if (link.directUrl) {
      props.onPressPreview({
        kind: "pdf",
        name: link.title,
        mimeType: "application/pdf",
        uri: link.directUrl,
        ...(cacheKey ? { cacheKey } : {}),
      });
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label.fullPath}
      onPress={handleOpen}
      style={{ width: TILE_WIDTH, height: TILE_HEIGHT }}
      className="overflow-hidden rounded-xl border border-border bg-card active:opacity-80"
    >
      <NativeDraggableMedia
        uri={uri}
        fileName={label.fullName}
        mimeType="application/pdf"
        dragEnabled={uri !== null}
        cornerRadius={12}
      />
      <View
        style={{ height: THUMB_HEIGHT }}
        className="relative w-full overflow-hidden bg-subtle/50"
      >
        {Platform.OS === "ios" && uri && !renderFailed ? (
          <NativePdfThumbnail
            uri={uri}
            cacheKey={cacheKey ?? null}
            fileName={label.fullName}
            style={{ width: TILE_WIDTH, height: THUMB_HEIGHT }}
            onPdfStatus={({ nativeEvent }) => {
              if (nativeEvent.status === "loaded" && nativeEvent.pageCount > 0) {
                setPageCount(nativeEvent.pageCount);
              } else if (nativeEvent.status === "error") {
                setRenderFailed(true);
              }
            }}
          />
        ) : (
          <View className="flex-1 items-center justify-center p-2">
            <View className="h-full w-12 gap-1.5 rounded border border-border bg-card p-2">
              <View className="h-1 w-6 rounded-full bg-foreground/25" />
              <View className="h-0.5 w-7 rounded-full bg-foreground-muted/30" />
              <View className="h-0.5 w-5 rounded-full bg-foreground-muted/25" />
            </View>
          </View>
        )}
        <View className="absolute bottom-1.5 left-1.5 rounded bg-danger/15 px-1.5 py-0.5">
          <Text className="text-[9px] font-t3-bold uppercase text-danger-foreground">PDF</Text>
        </View>
        {pageCount && pageCount > 0 ? (
          <View className="absolute right-1.5 bottom-1.5 rounded border border-border/70 bg-card/90 px-1.5 py-0.5">
            <Text className="text-[9px] font-t3-medium tabular-nums text-foreground-muted">
              {gt({ context: "abbreviated PDF page count" })`${{ count: pageCount }} p`}
            </Text>
          </View>
        ) : null}
      </View>
      <TileCaption label={label} />
    </Pressable>
  );
}

function InlineMarkdownThumbnailTile(props: {
  readonly link: InlineMarkdownPreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const relativePath = resolveWorkspaceFilePath(props.workspaceRoot, props.link.path);
  const fileResult = useAtomValue(
    projectEnvironment.readFile({
      environmentId: props.environmentId,
      input: { cwd: props.workspaceRoot, relativePath },
    }),
  );
  const fileAsset = useAssetUrlState(
    props.environmentId,
    buildFileDragAssetResource({
      path: relativePath,
      threadId: props.threadId,
      cwd: props.workspaceRoot,
    }),
  );
  const dragUri = fileAsset._tag === "Success" ? fileAsset.url : null;

  const failed = AsyncResult.isFailure(fileResult);
  const preview = AsyncResult.isSuccess(fileResult)
    ? extractMarkdownThumbnailPreview(fileResult.value.contents)
    : null;

  const openFile = () => {
    void Haptics.selectionAsync();
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(relativePath),
    });
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label.fullPath}
      onPress={openFile}
      style={{ width: TILE_WIDTH, height: TILE_HEIGHT }}
      className="overflow-hidden rounded-xl border border-border bg-card active:opacity-80"
    >
      <NativeDraggableMedia
        uri={dragUri}
        fileName={props.label.fullName}
        mimeType="text/markdown"
        dragEnabled={dragUri !== null}
        cornerRadius={12}
      />
      <View
        style={{ height: THUMB_HEIGHT }}
        className="w-full overflow-hidden bg-subtle/30 px-2.5 py-2"
      >
        {preview === null && !failed ? (
          <View className="gap-1.5 pt-0.5">
            <View className="h-2 w-20 rounded-full bg-foreground-muted/20" />
            <View className="h-1.5 w-full rounded-full bg-foreground-muted/15" />
            <View className="h-1.5 w-4/5 rounded-full bg-foreground-muted/15" />
            <View className="h-1.5 w-3/5 rounded-full bg-foreground-muted/10" />
          </View>
        ) : failed ? (
          <View className="flex-1 items-center justify-center">
            <SymbolView name="doc.text" size={18} tintColorClassName="accent-foreground-muted" />
          </View>
        ) : preview?.empty ? (
          <View className="flex-1 items-center justify-center">
            <Text className="text-2xs text-foreground-muted">{gt`Empty`}</Text>
          </View>
        ) : (
          <View className="flex-1 overflow-hidden">
            {preview?.heading ? (
              <Text
                numberOfLines={1}
                className="text-[10px] font-t3-semibold leading-[14px] text-foreground"
              >
                {preview.heading}
              </Text>
            ) : null}
            {preview?.excerpt ? (
              <Text
                numberOfLines={preview.heading ? 3 : 4}
                className="mt-0.5 text-[9px] leading-[13px] text-foreground-muted"
              >
                {preview.excerpt}
              </Text>
            ) : null}
          </View>
        )}
      </View>
      <TileCaption label={props.label} />
    </Pressable>
  );
}

export function ThreadInlineAssetPreviews(props: {
  readonly markdown: string;
  readonly enabled: boolean;
  readonly isStreaming?: boolean;
  readonly bleed?: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const bleed = props.bleed ?? true;

  if (props.isStreaming || !props.enabled || !props.markdown) return null;

  const canReadFiles = readEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const extracted = extractInlinePreviewLinks(props.markdown, {
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: props.workspaceRoot,
    maxItems: RAIL_VISIBLE_CAP + 1,
  });
  const eligible = extracted.filter(
    (link) => link.kind !== "markdown" || (canReadFiles && Boolean(props.workspaceRoot)),
  );

  if (eligible.length === 0) return null;

  const hasOverflow = eligible.length > RAIL_VISIBLE_CAP;
  const visibleLinks = hasOverflow ? eligible.slice(0, RAIL_VISIBLE_CAP) : eligible;
  const labels = disambiguateInlinePreviewLabels(visibleLinks, props.workspaceRoot, messages);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={TILE_WIDTH + RAIL_GAP}
      decelerationRate="fast"
      style={{ height: TILE_HEIGHT }}
      className={bleed ? "mt-3 -mx-4" : "mt-2.5"}
      contentContainerStyle={{
        paddingHorizontal: bleed ? 16 : 0,
        gap: RAIL_GAP,
        alignItems: "stretch",
      }}
    >
      {visibleLinks.map((link, index) => {
        const label = labels[index]!;
        if (link.kind === "image") {
          return (
            <InlineImageThumbnailTile
              key={link.id}
              link={link}
              label={label}
              environmentId={props.environmentId}
              threadId={props.threadId}
              workspaceRoot={props.workspaceRoot}
              onPressPreview={props.onPressPreview}
            />
          );
        }
        if (link.kind === "pdf") {
          return (
            <InlinePdfThumbnailTile
              key={link.id}
              link={link}
              label={label}
              environmentId={props.environmentId}
              onPressPreview={props.onPressPreview}
            />
          );
        }
        return (
          <InlineMarkdownThumbnailTile
            key={link.id}
            link={link}
            label={label}
            environmentId={props.environmentId}
            threadId={props.threadId}
            workspaceRoot={props.workspaceRoot!}
          />
        );
      })}
      {hasOverflow ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`All artifacts`}
          onPress={() => {
            void Haptics.selectionAsync();
            navigation.navigate("ThreadArtifacts", {
              environmentId: String(props.environmentId),
              threadId: String(props.threadId),
            });
          }}
          style={{ width: TILE_WIDTH, height: TILE_HEIGHT }}
          className="items-center justify-center gap-1.5 rounded-xl border border-border bg-subtle/40 active:opacity-80"
        >
          <SymbolView
            name="photo.on.rectangle.angled"
            size={18}
            tintColorClassName="accent-foreground-muted"
          />
          <Text className="text-xs font-t3-medium text-foreground">{gt`All artifacts`}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}
