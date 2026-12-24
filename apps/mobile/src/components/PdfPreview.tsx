import { useGT } from "gt-react-native";
import { useState } from "react";
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { WebView } from "react-native-webview";

import {
  extractScrollChromeSample,
  type ReaderScrollSample,
} from "../features/files/readerChromeScroll";
import { FilePreviewLoading, FilePreviewNotice } from "../features/files/FilePreviewFeedback";
import { webViewDecelerationRate } from "../lib/webViewDecelerationRate";

export interface PdfPreviewProps {
  readonly uri: string;
  readonly refreshUri?: () => Promise<string | null>;
  readonly onScrollSample?: (sample: ReaderScrollSample) => void;
  /** Android: replaces the error when the URL serves something else, such as a web page. */
  readonly onNotPdf?: (error: unknown) => void;
}

export function PdfPreview(props: PdfPreviewProps) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="flex-1 bg-card">
      {error ? <FilePreviewNotice title={gt`Could not load PDF`}>{error}</FilePreviewNotice> : null}
      <WebView
        source={{ uri: props.uri }}
        originWhitelist={["*"]}
        automaticallyAdjustContentInsets={false}
        decelerationRate={webViewDecelerationRate}
        contentInsetAdjustmentBehavior="never"
        startInLoadingState
        onScroll={
          props.onScrollSample
            ? (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                props.onScrollSample?.(extractScrollChromeSample(event));
              }
            : undefined
        }
        onError={(event) =>
          setError(event.nativeEvent.description || gt`The PDF could not be loaded.`)
        }
        onHttpError={(event) =>
          setError(gt`The server returned HTTP ${{ statusCode: event.nativeEvent.statusCode }}.`)
        }
        renderLoading={() => <FilePreviewLoading message={gt`Loading PDF...`} background="card" />}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
