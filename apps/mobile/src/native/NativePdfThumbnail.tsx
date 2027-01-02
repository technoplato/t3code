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

export function NativePdfThumbnail(_props: NativePdfThumbnailProps) {
  return null;
}
