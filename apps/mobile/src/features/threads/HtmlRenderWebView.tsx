import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_EXPORT_SCRIPT,
  HTML_RENDER_NATIVE_MEASURE_SCRIPT,
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFitHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderArtifactCapabilities,
  readHtmlRenderContentHeight,
  readHtmlRenderExportRequest,
  readHtmlRenderImageRequest,
  type HtmlRenderArtifactCapabilities,
  type HtmlRenderExportRequest,
  type HtmlRenderExportSvg,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  ActionSheetIOS,
  Dimensions,
  Platform,
  Pressable,
  View,
  type ColorValue,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  downloadAndShareAttachment,
  downloadAttachmentForPreview,
  shareGeneratedAttachment,
  writeGeneratedAttachmentFile,
  type AttachmentPreviewFile,
} from "../../lib/attachmentDownload";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { saveToMediaLibrary } from "../../lib/saveToMediaLibrary";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { NativeDraggableMedia } from "../../native/NativeDraggableMedia";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 34;
const FULL_SCREEN_GUTTER = 16;
const MAX_MEASURED_CONTENT_HEIGHTS = 200;
const MAX_STAGED_SVG_DRAG_BYTES = 4_000_000;
const EXPORT_REQUEST_TIMEOUT_MS = 6_000;

const measuredContentHeights = new Map<string, number>();

function contentHeightKey(attachmentId: string, width: number): string {
  return `${attachmentId}:${Math.round(width)}`;
}

function rememberContentHeight(attachmentId: string, width: number, height: number) {
  const key = contentHeightKey(attachmentId, width);
  measuredContentHeights.delete(key);
  measuredContentHeights.set(key, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

export function useHtmlRenderTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
  );
}

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

type Overflow = { readonly x: boolean; readonly y: boolean };

const NO_OVERFLOW: Overflow = { x: false, y: false };

function readOverflowMessage(message: unknown): Overflow | null {
  return typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === OVERFLOW_MESSAGE_TYPE &&
    "x" in message &&
    typeof message.x === "boolean" &&
    "y" in message &&
    typeof message.y === "boolean"
    ? { x: message.x, y: message.y }
    : null;
}

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

function pngFileNameFor(svgFileName: string): string {
  const stem = svgFileName.replace(/\.svg$/i, "").trim() || "Graphic";
  return `${stem}.png`;
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

export interface HtmlRenderWebViewHandle {
  readonly openExportMenu: () => void;
  readonly exportSvg: (
    index: number,
    format: "svg" | "png",
  ) => Promise<HtmlRenderExportRequest | null>;
}

interface ExportActionItem {
  readonly label: string;
  readonly run: () => void;
}

export function HtmlRenderWebView(props: {
  readonly uri: string;
  readonly title: string;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly nested: boolean;
  readonly handleRef?: Ref<HtmlRenderWebViewHandle>;
  readonly onContentHeight?: (height: number) => void;
  readonly onCapabilities?: (capabilities: HtmlRenderArtifactCapabilities) => void;
  readonly onOpenFullScreen?: () => void;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const barOverlap = useBarOverlap();
  const bottomInset = useUnadjustedBottomInset();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const webView = useRef<WebView<object>>(null);
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const capabilitiesRef = useRef<HtmlRenderArtifactCapabilities>({ svgCount: 0, svgs: [] });
  const exportSeq = useRef(0);
  const pendingExports = useRef(
    new Map<string, (response: HtmlRenderExportRequest | null) => void>(),
  );
  const activeExportAbort = useRef<AbortController | null>(null);
  const source = { uri: props.uri + htmlRenderThemeFragment(initialTheme) };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up pending export requests and active downloads on unmount
  useEffect(
    () => () => {
      activeExportAbort.current?.abort();
      activeExportAbort.current = null;
      for (const resolve of pendingExports.current.values()) {
        resolve(null);
      }
      pendingExports.current.clear();
    },
    [],
  );

  const requestExport = (
    index: number,
    format: "svg" | "png",
  ): Promise<HtmlRenderExportRequest | null> => {
    const view = webView.current;
    if (!view) return Promise.resolve(null);
    const requestId = `exp-${++exportSeq.current}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pendingExports.current.delete(requestId)) {
          resolve(null);
        }
      }, EXPORT_REQUEST_TIMEOUT_MS);
      pendingExports.current.set(requestId, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      view.injectJavaScript(
        `window.__t3ExportSvg && window.__t3ExportSvg(${Math.max(0, Math.floor(index))}, ${JSON.stringify(format)}, ${JSON.stringify(requestId)}); true;`,
      );
    });
  };

  const runAsyncExport = (work: (signal: AbortSignal) => Promise<void>) => {
    activeExportAbort.current?.abort();
    const controller = new AbortController();
    activeExportAbort.current = controller;
    void work(controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        Dialog.alert(
          gt`Could not export artifact`,
          error instanceof Error ? error.message : gt`Try again.`,
        );
      })
      .finally(() => {
        if (activeExportAbort.current === controller) {
          activeExportAbort.current = null;
        }
      });
  };

  const shareSvg = (svg: HtmlRenderExportSvg) => {
    runAsyncExport(async (signal) => {
      const bytes = new TextEncoder().encode(svg.markup);
      const shared = await shareGeneratedAttachment({
        bytes,
        attachment: { name: svg.fileName, mimeType: "image/svg+xml" },
        signal,
      });
      if (!shared && !signal.aborted) {
        Dialog.alert(gt`Could not export artifact`, gt`Sharing is unavailable on this device.`);
      }
    });
  };

  const exportSvgByIndex = (index: number, format: "svg" | "png", saveToPhotos: boolean) => {
    runAsyncExport(async (signal) => {
      const response = await requestExport(index, format);
      if (signal.aborted) return;
      if (format === "svg") {
        if (!response?.svg) {
          throw new Error(gt`Could not extract the SVG graphic.`);
        }
        const bytes = new TextEncoder().encode(response.svg.markup);
        const shared = await shareGeneratedAttachment({
          bytes,
          attachment: { name: response.svg.fileName, mimeType: "image/svg+xml" },
          signal,
        });
        if (!shared && !signal.aborted) {
          Dialog.alert(gt`Could not export artifact`, gt`Sharing is unavailable on this device.`);
        }
        return;
      }
      if (!response?.pngDataUrl) {
        throw new Error(gt`Could not render a PNG image from this graphic.`);
      }
      const pngName = pngFileNameFor(response.svg?.fileName ?? props.title);
      const file = await downloadAttachmentForPreview({
        url: response.pngDataUrl,
        attachment: { name: pngName, mimeType: "image/png" },
        signal,
        allowInlineImage: true,
      });
      if (!file || signal.aborted) return;
      try {
        if (saveToPhotos) {
          await saveToMediaLibrary(file.uri, "image/png", pngName);
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } else {
          await file.share(signal);
        }
      } finally {
        file.dispose();
      }
    });
  };

  const shareHtml = () => {
    runAsyncExport(async (signal) => {
      await downloadAndShareAttachment({
        url: withoutFragment(props.uri) ?? props.uri,
        attachment: { name: htmlRenderFileName(props.title), mimeType: "text/html" },
        signal,
      });
    });
  };

  const shareInlineImage = (
    image: { readonly src: string; readonly name: string },
    saveToPhotos: boolean,
  ) => {
    runAsyncExport(async (signal) => {
      const file = await downloadAttachmentForPreview({
        url: image.src,
        attachment: { name: image.name || "Image.png", mimeType: "image/png" },
        signal,
        allowInlineImage: true,
      });
      if (!file || signal.aborted) return;
      try {
        if (saveToPhotos) {
          await saveToMediaLibrary(file.uri, "image/png", image.name || "Image.png");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } else {
          await file.share(signal);
        }
      } finally {
        file.dispose();
      }
    });
  };

  const presentExportSheet = (title: string, items: ReadonlyArray<ExportActionItem>) => {
    if (items.length === 0) return;
    if (Platform.OS === "ios") {
      const cancelLabel = gt`Cancel`;
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title,
          options: [...items.map((item) => item.label), cancelLabel],
          cancelButtonIndex: items.length,
        },
        (buttonIndex) => {
          const chosen = items[buttonIndex];
          chosen?.run();
        },
      );
      return;
    }
    Dialog.alert(title, undefined, [
      ...items.slice(0, 2).map((item) => ({ text: item.label, onPress: item.run })),
      { text: gt`Cancel`, style: "cancel" },
    ]);
  };

  const openExportMenuForRequest = (request: HtmlRenderExportRequest | null) => {
    const svgs = request?.svgs.length ? request.svgs : capabilitiesRef.current.svgs;
    const actions: ExportActionItem[] = [];

    if (request?.svg) {
      const targetSvg = request.svg;
      actions.push({
        label: gt`Download SVG`,
        run: () => shareSvg(targetSvg),
      });
      if (Platform.OS === "ios") {
        actions.push({
          label: gt`Save PNG to Photos`,
          run: () => exportSvgByIndex(targetSvg.index, "png", true),
        });
      }
      actions.push({
        label: gt`Share PNG`,
        run: () => exportSvgByIndex(targetSvg.index, "png", false),
      });
    } else if (request?.image) {
      const targetImage = request.image;
      if (Platform.OS === "ios") {
        actions.push({
          label: gt`Save image to Photos`,
          run: () => shareInlineImage(targetImage, true),
        });
      }
      actions.push({
        label: gt`Share image`,
        run: () => shareInlineImage(targetImage, false),
      });
    } else if (svgs.length === 1) {
      const only = svgs[0]!;
      actions.push({
        label: gt`Download SVG`,
        run: () => exportSvgByIndex(only.index, "svg", false),
      });
      if (Platform.OS === "ios") {
        actions.push({
          label: gt`Save PNG to Photos`,
          run: () => exportSvgByIndex(only.index, "png", true),
        });
      }
      actions.push({
        label: gt`Share PNG`,
        run: () => exportSvgByIndex(only.index, "png", false),
      });
    } else if (svgs.length > 1) {
      for (const summary of svgs.slice(0, 5)) {
        actions.push({
          label: gt`Download SVG: ${{ name: summary.label }}`,
          run: () => exportSvgByIndex(summary.index, "svg", false),
        });
      }
    }

    actions.push({
      label: gt`Download HTML`,
      run: shareHtml,
    });

    if (props.nested && props.onOpenFullScreen) {
      const openFullScreen = props.onOpenFullScreen;
      actions.push({
        label: gt`Open full screen`,
        run: openFullScreen,
      });
    }

    const sheetTitle = request?.svg?.label || request?.image?.name || props.title;
    presentExportSheet(sheetTitle, actions);
  };

  useImperativeHandle(props.handleRef, () => ({
    openExportMenu: () => {
      void Haptics.selectionAsync();
      openExportMenuForRequest(null);
    },
    exportSvg: requestExport,
  }));

  const restart = () => {
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.();
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.());
  const scrollable = !props.nested || overflow.x || overflow.y;
  const injectedJavaScript =
    (props.nested ? HTML_RENDER_NATIVE_MEASURE_SCRIPT : "") +
    HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
    HTML_RENDER_NATIVE_EXPORT_SCRIPT +
    HTML_RENDER_NATIVE_SELECTION_SCRIPT;

  return (
    <View
      ref={container}
      collapsable={false}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              paddingBottom: bottomInset,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Only pages
        // with vertical overflow hold vertical drags until they reach an edge.
        nestedScrollEnabled={props.nested && overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        // iOS asks about subframes too, and the default list cancels srcdoc iframes.
        originWhitelist={["http://*", "https://*", "about:srcdoc"]}
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          withoutFragment(request.url) === withoutFragment(props.uri)
        }
        onOpenWindow={(event) => {
          const url = event.nativeEvent.targetUrl;
          if (/^https?:/i.test(url)) void openLink(url);
        }}
        onLoadStart={cutLoad.handleLoadStart}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={() => {
          cutLoad.handleLoadEnd();
          setLoaded(true);
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
        }}
        onError={props.onLoadError}
        onHttpError={props.onLoadError}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        injectedJavaScript={injectedJavaScript}
        onMessage={(event: WebViewMessageEvent) => {
          const message = parseMessage(event.nativeEvent.data);
          if (props.nested) {
            const measured = readHtmlRenderContentHeight(message);
            if (measured !== undefined) {
              props.onContentHeight?.(measured);
              return;
            }
            const next = readOverflowMessage(message);
            if (next !== null) {
              setOverflow(next);
              return;
            }
          }
          const capabilities = readHtmlRenderArtifactCapabilities(message);
          if (capabilities !== undefined) {
            capabilitiesRef.current = capabilities;
            props.onCapabilities?.(capabilities);
            return;
          }
          const exportRequest = readHtmlRenderExportRequest(message);
          if (exportRequest !== undefined) {
            if (exportRequest.trigger === "request" && exportRequest.requestId) {
              const resolver = pendingExports.current.get(exportRequest.requestId);
              if (resolver) {
                pendingExports.current.delete(exportRequest.requestId);
                resolver(exportRequest);
              }
              return;
            }
            if (exportRequest.trigger === "long-press") {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              openExportMenuForRequest(exportRequest);
              return;
            }
          }
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <Pressable
          accessibilityRole="button"
          className="absolute right-3 justify-center rounded-lg bg-card px-4 py-2"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              Dialog.alert(
                gt`Quote is too long`,
                gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, quote selected text",
          })`Cite`}</Text>
        </Pressable>
      ) : null}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const heightCacheKey = contentHeightKey(attachmentId, props.frameWidth);
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly height: number;
  } | null>(() => {
    const cached = measuredContentHeights.get(heightCacheKey);
    return cached !== undefined ? { key: heightCacheKey, height: cached } : null;
  });
  const contentHeight =
    measured?.key === heightCacheKey ? measured.height : measuredContentHeights.get(heightCacheKey);
  const height = htmlRenderFitHeight(props.render, props.frameWidth, contentHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [capabilities, setCapabilities] = useState<HtmlRenderArtifactCapabilities>({
    svgCount: 0,
    svgs: [],
  });
  const [stagedSvgDrag, setStagedSvgDrag] = useState<{
    readonly uri: string;
    readonly fileName: string;
  } | null>(null);
  const stagedSvgFileRef = useRef<AttachmentPreviewFile | null>(null);
  const stagedSvgSignatureRef = useRef<string | null>(null);
  const webViewHandleRef = useRef<HtmlRenderWebViewHandle>(null);
  const retried = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes any cached SVG drag file when the row unmounts
  useEffect(
    () => () => {
      stagedSvgFileRef.current?.dispose();
      stagedSvgFileRef.current = null;
    },
    [],
  );

  // Stage the primary SVG to a small local file URI once detected so iOS drag-out works immediately
  // without passing large SVG markup across the native view bridge.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- materializes the primary inline SVG into a local drag file when SVG capabilities arrive
  useEffect(() => {
    if (Platform.OS !== "ios" || !uri || failed || capabilities.svgCount === 0) return;
    const primary = capabilities.svgs[0];
    if (!primary) return;
    const signature = `${uri}:${attempt}:${primary.index}:${primary.fileName}`;
    if (stagedSvgSignatureRef.current === signature) return;
    let cancelled = false;
    void webViewHandleRef.current?.exportSvg(primary.index, "svg").then(async (response) => {
      if (cancelled || !response?.svg) return;
      const bytes = new TextEncoder().encode(response.svg.markup);
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_STAGED_SVG_DRAG_BYTES) return;
      const file = await writeGeneratedAttachmentFile({
        bytes,
        attachment: { name: response.svg.fileName, mimeType: "image/svg+xml" },
      });
      if (cancelled) {
        file.dispose();
        return;
      }
      stagedSvgFileRef.current?.dispose();
      stagedSvgFileRef.current = file;
      stagedSvgSignatureRef.current = signature;
      setStagedSvgDrag({ uri: file.uri, fileName: response.svg.fileName });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, capabilities, failed, uri]);

  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  const openFullScreen = () => {
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      attachmentId,
      name: fileName,
      mimeType: "text/html",
      sizeBytes: "0",
      htmlRender: "1",
      ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
    });
  };

  const dragUri = stagedSvgDrag?.uri ?? (uri ? (withoutFragment(uri) ?? uri) : null);
  const dragFileName = stagedSvgDrag?.fileName ?? fileName;
  const dragMimeType = stagedSvgDrag ? "image/svg+xml" : "text/html";
  const hasSvg = capabilities.svgCount > 0;

  return (
    <View style={{ marginBottom: ROW_BOTTOM_MARGIN }}>
      <View
        style={{ height: ACTION_ROW_HEIGHT }}
        className="flex-row items-center justify-end gap-1.5"
      >
        {uri !== null && !failed ? (
          <>
            {Platform.OS === "ios" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={hasSvg ? gt`Drag or save SVG` : gt`Drag or save HTML`}
                accessibilityHint={gt`Drag out of chat, or tap to download`}
                hitSlop={6}
                className="h-7 flex-row items-center gap-1 rounded-full border border-border/60 bg-card/80 px-2.5 active:opacity-75"
                onPress={() => webViewHandleRef.current?.openExportMenu()}
              >
                <NativeDraggableMedia
                  uri={dragUri}
                  fileName={dragFileName}
                  mimeType={dragMimeType}
                  dragEnabled={dragUri !== null}
                  cornerRadius={14}
                />
                <SymbolView
                  name="square.and.arrow.up"
                  size={11}
                  tintColor={props.iconColor}
                  type="monochrome"
                />
                <Text className="text-[11px] font-t3-medium text-foreground-muted">
                  {hasSvg ? "SVG" : "HTML"}
                </Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Download or share ${{ title }}`}
                hitSlop={8}
                className="h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-card/80 active:opacity-75"
                onPress={() => webViewHandleRef.current?.openExportMenu()}
              >
                <SymbolView
                  name="square.and.arrow.up"
                  size={12}
                  tintColor={props.iconColor}
                  type="monochrome"
                />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Open ${{ title }}`}
              hitSlop={8}
              className="h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-card/80 active:opacity-75"
              onPress={openFullScreen}
            >
              <SymbolView
                name="arrow.up.left.and.arrow.down.right"
                size={12}
                tintColor={props.iconColor}
                type="monochrome"
              />
            </Pressable>
          </>
        ) : null}
      </View>
      <View style={{ height }}>
        {uri !== null && !failed ? (
          <HtmlRenderWebView
            key={`${uri}:${attempt}`}
            uri={uri}
            title={title}
            onCite={props.onCite}
            nested
            handleRef={webViewHandleRef}
            onContentHeight={(nextHeight) => {
              rememberContentHeight(attachmentId, props.frameWidth, nextHeight);
              setMeasured({ key: heightCacheKey, height: nextHeight });
            }}
            onCapabilities={setCapabilities}
            onOpenFullScreen={openFullScreen}
            onLoadError={handleLoadError}
          />
        ) : failed || asset._tag === "Failure" ? (
          <>
            {failed ? (
              <NewSessionListener
                environmentId={props.environmentId}
                onSession={() => {
                  retried.current = false;
                  handleLoadError();
                }}
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reload ${{ title }}`}
              className="flex-1 items-center justify-center"
              onPress={reload}
            >
              <Text className="text-sm text-foreground-muted">
                <T>Page unavailable</T>
              </Text>
            </Pressable>
          </>
        ) : (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </View>
  );
}
