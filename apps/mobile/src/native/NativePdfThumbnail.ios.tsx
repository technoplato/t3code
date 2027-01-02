import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

export interface PdfThumbnailStatusEvent {
  readonly status: "loaded" | "error";
  readonly pageCount: number;
}

export interface NativePdfThumbnailProps extends ViewProps {
  readonly uri: string | null;
  readonly cacheKey?: string | null;
  readonly fileName?: string | null;
  readonly onPdfStatus?: (event: { readonly nativeEvent: PdfThumbnailStatusEvent }) => void;
}

function resolvePdfThumbnailView() {
  try {
    return requireNativeView<NativePdfThumbnailProps>("T3NativeControls", "PdfThumbnail");
  } catch {
    return null;
  }
}

const NativeView = resolvePdfThumbnailView();

export function NativePdfThumbnail(props: NativePdfThumbnailProps) {
  if (!NativeView || !props.uri) return null;
  return <NativeView {...props} />;
}
