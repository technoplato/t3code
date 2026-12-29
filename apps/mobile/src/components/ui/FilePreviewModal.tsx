import * as Dialog from "./Dialog";
import { requireNativeModule } from "expo";
import { useMessages, msg, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import type {
  FilePreviewImage,
  FilePreviewModalProps,
  FilePreviewViewerProps,
} from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";

export type {
  FilePreviewItem,
  FilePreviewSource,
  ResolvedFilePreviewSource,
} from "./FilePreviewModal.types";

const NativeControls = requireNativeModule<{
  presentFile(
    uri: string,
    name: string,
    sourceIdentifier: string,
    identifier: string,
    webLink: boolean,
  ): Promise<void>;
  presentFiles(
    uris: readonly (string | null)[],
    names: readonly string[],
    selectedIndex: number,
    sourceIdentifiers: readonly string[],
    identifier: string,
  ): Promise<number | void>;
  updateFile(identifier: string, index: number, uri: string | null): Promise<void>;
  dismissFile(identifier: string): Promise<void>;
  isFilePreviewFinished(identifier: string): boolean;
  addListener?: (
    eventName: "filePreviewPageChange",
    listener: (event: { readonly identifier: string; readonly index: number }) => void,
  ) => { remove(): void };
}>("T3NativeControls");

// Null tells the viewer an image failed; undefined means its URL has not arrived yet.
const nativeUri = (image: FilePreviewImage) => (image.failed ? null : image.uri);

function NativeFilePreview(props: FilePreviewViewerProps) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const identifier = useId();
  // Later URLs reach the native presentation through updateFile instead of presenting again.
  const [presented] = useState(props.source);
  const delivered = useRef<(string | null | undefined)[]>([]);
  const onRequestClose = useEffectEvent((finalIndex?: number) => props.onRequestClose(finalIndex));
  const onPageChange = useEffectEvent((index: number) => props.onPageChange?.(index));
  const onPresent = useEffectEvent((isFinished: () => boolean) => props.onPresent?.(isFinished));
  const onOpenError = useEffectEvent((error: unknown) => {
    if (props.onOpenError) props.onOpenError(error);
    else
      Dialog.alert(gt`Could not open preview`, gt`The file could not be loaded. Please try again.`);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- presents the native file preview and dismisses it on cleanup
  useEffect(() => {
    let canceled = false;
    let finalIndex: number | undefined;
    let presentation: Promise<number | void>;
    const pageSubscription =
      presented.kind === "image"
        ? NativeControls.addListener?.("filePreviewPageChange", (event) => {
            if (canceled || event.identifier !== identifier) return;
            finalIndex = event.index;
            onPageChange(event.index);
          })
        : undefined;
    // Images hand over before every URL resolves; other files must download first so Quick Look can refuse them.
    if (presented.kind === "image") {
      const { images, selectedIndex } = presented;
      finalIndex = selectedIndex;
      delivered.current = images.map((image) => image.uri);
      presentation = NativeControls.presentFiles(
        images.map((image) => image.uri ?? null),
        images.map(
          (image) =>
            image.name ?? readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        ),
        selectedIndex,
        images.map((image) => image.sourceIdentifier ?? ""),
        identifier,
      );
    } else {
      const { uri, name, sourceIdentifier, webLink } = presented;
      presentation = NativeControls.presentFile(
        uri,
        name ?? readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        sourceIdentifier ?? "",
        identifier,
        webLink ?? false,
      );
    }
    onPresent(() => NativeControls.isFilePreviewFinished(identifier));
    void presentation
      .then((resolvedIndex) => {
        if (typeof resolvedIndex === "number") {
          finalIndex = resolvedIndex;
          if (!canceled) onPageChange(resolvedIndex);
        }
      })
      .catch((error: unknown) => {
        if (!canceled) onOpenError(error);
      })
      .finally(() => {
        if (!canceled) onRequestClose(finalIndex);
      });
    return () => {
      canceled = true;
      pageSubscription?.remove();
      void NativeControls.dismissFile(identifier).catch(() => undefined);
    };
  }, [presented, identifier]);

  const images = props.source.kind === "image" ? props.source.images : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands image URLs that resolve after opening to the native viewer
  useEffect(() => {
    images?.forEach((image, index) => {
      const uri = nativeUri(image);
      if (uri === undefined || delivered.current[index] === uri) return;
      delivered.current[index] = uri;
      void NativeControls.updateFile(identifier, index, uri).catch(() => undefined);
    });
  }, [images, identifier]);

  return null;
}

/** Shows images, PDFs and documents full screen in the native viewer (Android: FilePreviewModal.android.tsx). */
export function FilePreviewModal(props: FilePreviewModalProps) {
  return <FilePreviewSession {...props} progressiveGallery Viewer={NativeFilePreview} />;
}
