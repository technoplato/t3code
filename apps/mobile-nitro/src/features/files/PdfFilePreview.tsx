import {
  formatPdfDownloadProgress,
  normalizePdfDownloadProgress,
  pdfExternalUrlCacheKey,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { useUnloadedAssetUrl } from "../../state/assets.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useUnadjustedBottomInset } from "../../ui/bottomInsets.ts";
import { PdfView } from "../../ui/PdfView.tsx";
import { useTheme } from "../../ui/theme.ts";
import { FilePasswordPrompt } from "./FilePasswordPrompt.tsx";

function pdfInitialPage(url: string): number {
  const hashIndex = url.indexOf("#");
  if (hashIndex === -1) return 1;
  const match = /(?:^|&)page=(\d+)/i.exec(url.slice(hashIndex + 1));
  const parsed = match ? Number.parseInt(match[1] ?? "1", 10) : 1;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function PdfLoadingSurface(props: {
  readonly title: string;
  readonly phase: "resolving" | "downloading";
  readonly progress?: PdfDownloadProgress | null;
  readonly onCancel?: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const progressText =
    props.phase === "downloading" && props.progress
      ? formatPdfDownloadProgress(props.progress)
      : null;
  const statusText =
    props.phase === "resolving"
      ? m(msg("Preparing PDF…"))
      : (progressText ?? m(msg("Downloading PDF…")));
  const fraction =
    props.phase === "downloading" && props.progress?.fraction != null
      ? Math.max(0.02, Math.min(1, props.progress.fraction))
      : null;

  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingLeft: 24,
        paddingRight: 24,
      }}
      style={{ background: theme.card }}
    >
      <View
        layout={{
          width: "100%",
          maxWidth: 340,
          gap: 16,
          padding: 20,
          borderWidth: 1,
        }}
        style={{
          background: theme.screen,
          cornerRadius: 16,
          borderColor: theme.border,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View
            layout={{
              width: 40,
              height: 40,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <Icon name="doc.text" size={20} color={theme.primary} />
          </View>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
              {props.title}
            </Text>
            <Text fontSize={12} color={theme.muted} numberOfLines={1}>
              {statusText}
            </Text>
          </View>
        </View>

        {fraction !== null ? (
          <View
            layout={{ width: "100%", height: 6 }}
            style={{ background: theme.subtleStrong, cornerRadius: 3 }}
          >
            <View
              layout={{ width: `${Math.round(fraction * 100)}%`, height: 6 }}
              style={{ background: theme.primary, cornerRadius: 3 }}
            />
          </View>
        ) : (
          <View layout={{ alignItems: "center", paddingTop: 2, paddingBottom: 2 }}>
            <ActivityIndicator />
          </View>
        )}

        {props.onCancel ? (
          <View layout={{ alignItems: "flex-end" }}>
            <Button label={m(msg("Cancel"))} tone="text" compact onPress={props.onCancel} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Native PDF viewer (PDFKit on iOS, PdfRenderer on Android) with progress, cache, cancel, and password unlock. */
export function PdfFilePreview(props: {
  readonly url: string | null;
  readonly title?: string | undefined;
  readonly cacheKey?: string | undefined;
  readonly resolutionError?: string | null | undefined;
  readonly onRefreshUrl?: (() => Promise<string | null>) | undefined;
  readonly onCancel?: () => void;
}) {
  const [refreshed, setRefreshed] = useState<{
    readonly from: string | null;
    readonly url: string;
  } | null>(null);
  const candidateUrl = refreshed?.from === props.url ? refreshed.url : props.url;
  const file = useUnloadedAssetUrl(candidateUrl);
  return (
    <PdfDocument
      key={file.url ?? "resolving"}
      url={file.url}
      title={props.title}
      cacheKey={props.cacheKey}
      resolutionError={props.resolutionError}
      onRefreshUrl={props.onRefreshUrl}
      onRefreshedUrl={(nextUrl) => setRefreshed({ from: props.url, url: nextUrl })}
      onCancel={props.onCancel}
      onLoaded={file.setLoaded}
    />
  );
}

function PdfDocument(props: {
  readonly url: string | null;
  readonly title?: string | undefined;
  readonly cacheKey?: string | undefined;
  readonly resolutionError?: string | null | undefined;
  readonly onRefreshUrl?: (() => Promise<string | null>) | undefined;
  readonly onRefreshedUrl: (url: string) => void;
  readonly onCancel?: () => void;
  readonly onLoaded: (loaded: boolean) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation();
  const bottomInset = useUnadjustedBottomInset();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<PdfDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordPrompt, setPasswordPrompt] = useState<{ readonly incorrect: boolean } | null>(
    null,
  );
  const closedRef = useRef(false);

  useEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
    };
  }, []);

  const fileName = props.title?.trim() || m(msg("PDF"));
  const handleCancel =
    props.onCancel ??
    (navigation.canGoBack()
      ? () => {
          navigation.goBack();
        }
      : undefined);

  const handleRetry = () => {
    setError(null);
    setProgress(null);
    setPasswordPrompt(null);
    setLoading(true);
    if (props.onRefreshUrl) {
      setRetrying(true);
      void props
        .onRefreshUrl()
        .catch(() => null)
        .then((nextUrl) => {
          if (closedRef.current) return;
          setRetrying(false);
          if (nextUrl && nextUrl !== props.url) {
            props.onRefreshedUrl(nextUrl);
          } else if (nextUrl || props.url) {
            setAttempt((value) => value + 1);
          } else {
            setError(
              props.resolutionError ?? m(msg("Reconnect to this environment and try again.")),
            );
          }
        });
      return;
    }
    setAttempt((value) => value + 1);
  };

  const activeError = error ?? (props.url === null ? (props.resolutionError ?? null) : null);

  if (retrying || (props.url === null && activeError === null)) {
    return <PdfLoadingSurface title={fileName} phase="resolving" onCancel={handleCancel} />;
  }

  if (activeError !== null) {
    return (
      <View
        layout={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          paddingLeft: 24,
          paddingRight: 24,
        }}
        style={{ background: theme.card }}
      >
        <Icon name="exclamationmark.triangle" size={28} color={theme.danger} />
        <Text fontSize={16} fontWeight="semibold" color={theme.foreground} textAlign="center">
          {m(msg("Could not load PDF"))}
        </Text>
        <Text
          fontSize={13}
          fontWeight="medium"
          color={theme.foreground}
          textAlign="center"
          numberOfLines={2}
        >
          {fileName}
        </Text>
        <Text fontSize={14} color={theme.muted} textAlign="center" numberOfLines={0}>
          {activeError}
        </Text>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {handleCancel ? (
            <Button label={m(msg("Cancel"))} tone="text" compact onPress={handleCancel} />
          ) : null}
          <Button label={m(msg("Try again"))} tone="secondary" compact onPress={handleRetry} />
        </View>
      </View>
    );
  }

  const effectiveUrl = props.url!;
  const effectiveCacheKey = props.cacheKey ?? pdfExternalUrlCacheKey(effectiveUrl);

  return (
    <View layout={{ flex: 1, paddingBottom: bottomInset }} style={{ background: theme.card }}>
      <PdfView
        key={`${effectiveUrl}:${attempt}`}
        url={effectiveUrl}
        title={props.title}
        cacheKey={effectiveCacheKey}
        password={password}
        initialPage={pdfInitialPage(effectiveUrl)}
        layout={{ flex: 1 }}
        onProgress={(bytesWritten, totalBytes) => {
          setProgress(normalizePdfDownloadProgress(bytesWritten, totalBytes));
        }}
        onLoadEnd={() => {
          props.onLoaded(true);
          setLoading(false);
          setPasswordPrompt(null);
        }}
        onPasswordRequired={(incorrect) => {
          props.onLoaded(true);
          setLoading(false);
          setPasswordPrompt({ incorrect });
        }}
        onError={(message) => {
          props.onLoaded(false);
          setLoading(false);
          setError(message || m(msg("The PDF could not be loaded.")));
        }}
        onLinkPress={(href) => {
          if (/^(?:https?|mailto):/i.test(href)) openUrl(href);
        }}
      />
      {passwordPrompt !== null ? (
        <View
          layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          style={{ background: theme.card }}
        >
          <FilePasswordPrompt
            incorrect={passwordPrompt.incorrect}
            onSubmit={(submitted) => {
              if (submitted === password) {
                setPasswordPrompt({ incorrect: true });
                return;
              }
              setPassword(submitted);
              setPasswordPrompt(null);
              setLoading(true);
            }}
          />
        </View>
      ) : loading ? (
        <View
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
          }}
        >
          <PdfLoadingSurface
            title={fileName}
            phase="downloading"
            progress={progress}
            onCancel={handleCancel}
          />
        </View>
      ) : null}
    </View>
  );
}
