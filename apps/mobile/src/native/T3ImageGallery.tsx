import { isIndexWithinWindow, windowedIndices } from "@t3tools/client-runtime/sibling-files";
import { useGT } from "gt-react-native";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  Image,
  Pressable,
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { EmptyState } from "../components/ui/EmptyState";
import { isHeldPress } from "../lib/heldPress";

export interface T3ImageGalleryProps {
  readonly urls: readonly string[];
  readonly names: readonly string[];
  readonly sourceIdentifiers: readonly string[];
  readonly selectedIndex: number;
  readonly onPageChange: (index: number) => void;
  readonly onTapPage: (index: number) => void;
  readonly onLongPress?: PressableProps["onLongPress"];
  readonly onPress?: PressableProps["onPress"];
  readonly android_disableSound?: PressableProps["android_disableSound"];
  readonly style?: StyleProp<ViewStyle>;
}

function AndroidGalleryPage(props: {
  readonly uri: string;
  readonly name: string;
  readonly width: number;
  readonly offsetX: number;
  readonly shouldDecode: boolean;
  readonly onTap: () => void;
  readonly onLongPress?: PressableProps["onLongPress"];
  readonly androidDisableSound?: PressableProps["android_disableSound"];
}) {
  const gt = useGT();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const failed = props.uri !== "" && failedUri === props.uri;

  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: props.offsetX,
        width: props.width,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open full-screen preview of ${{ name: props.name }}`}
        android_disableSound={props.androidDisableSound}
        disabled={failed || props.uri === ""}
        className="flex-1 items-center justify-center p-4"
        onLongPress={props.onLongPress}
        onPress={(event) => {
          if (isHeldPress(event)) {
            props.onLongPress?.(event);
            return;
          }
          props.onTap();
        }}
      >
        {!props.shouldDecode || props.uri === "" ? (
          <AppActivityIndicator />
        ) : failed ? (
          <EmptyState title={gt`Image unavailable`} detail={gt`The image could not be rendered.`} />
        ) : (
          <Image
            accessible={false}
            source={{ uri: props.uri, cache: "force-cache" }}
            className="h-full w-full"
            resizeMode="contain"
            onError={() => setFailedUri(props.uri)}
          />
        )}
      </Pressable>
    </View>
  );
}

/** Virtualized horizontal paging gallery for Android and non-iOS environments (mounts only ±2, decodes only ±1). */
export function T3ImageGallery(props: T3ImageGalleryProps) {
  const [pageWidth, setPageWidth] = useState(0);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastScrolledIndexRef = useRef(-1);
  const lastUrlsCountRef = useRef(0);
  const lastActiveUrlRef = useRef("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the pager when selectedIndex or layout width changes externally
  useEffect(() => {
    if (pageWidth <= 0 || props.urls.length === 0) return;
    const clamped = Math.max(0, Math.min(props.urls.length - 1, props.selectedIndex));
    const countChanged = lastUrlsCountRef.current !== props.urls.length;
    const nextUrl = props.urls[clamped] ?? "";
    const sameActiveImage = lastActiveUrlRef.current !== "" && nextUrl === lastActiveUrlRef.current;
    if (!countChanged && lastScrolledIndexRef.current === clamped) {
      lastActiveUrlRef.current = nextUrl;
      return;
    }
    // Snap silently on initial mount, async folder hydration (1 -> N), or re-indexing the same image.
    const animated = lastScrolledIndexRef.current !== -1 && !countChanged && !sameActiveImage;
    lastScrolledIndexRef.current = clamped;
    lastUrlsCountRef.current = props.urls.length;
    lastActiveUrlRef.current = nextUrl;
    scrollRef.current?.scrollTo({ x: clamped * pageWidth, y: 0, animated });
  }, [pageWidth, props.selectedIndex, props.urls]);

  const commitOffset = (offsetX: number) => {
    if (pageWidth <= 0 || props.urls.length === 0) return;
    const next = Math.max(0, Math.min(props.urls.length - 1, Math.round(offsetX / pageWidth)));
    lastScrolledIndexRef.current = next;
    lastUrlsCountRef.current = props.urls.length;
    lastActiveUrlRef.current = props.urls[next] ?? "";
    if (next !== props.selectedIndex) {
      props.onPageChange(next);
    }
  };

  const handleMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    commitOffset(event.nativeEvent.contentOffset.x);
  };

  const handleScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (pageWidth <= 0 || props.urls.length === 0) return;
    const offsetX = event.nativeEvent.contentOffset.x;
    const velocityX = Math.abs(event.nativeEvent.velocity?.x ?? 0);
    const aligned = Math.abs(offsetX - Math.round(offsetX / pageWidth) * pageWidth) < 1;
    if (velocityX < 0.05 || aligned) {
      commitOffset(offsetX);
    }
  };

  const mountedIndices = windowedIndices(props.selectedIndex, props.urls.length, 2);

  return (
    <View
      style={props.style ?? { flex: 1 }}
      onLayout={(event) => {
        const nextWidth = Math.round(event.nativeEvent.layout.width);
        if (nextWidth > 0 && nextWidth !== pageWidth) {
          lastScrolledIndexRef.current = -1;
          setPageWidth(nextWidth);
        }
      }}
    >
      {pageWidth > 0 ? (
        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEnabled={props.urls.length > 1}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onScrollEndDrag={handleScrollEndDrag}
          contentContainerStyle={{
            width: pageWidth * Math.max(1, props.urls.length),
            height: "100%",
          }}
        >
          {mountedIndices.map((index) => (
            <AndroidGalleryPage
              key={props.sourceIdentifiers[index] ?? `${props.names[index] ?? ""}:${index}`}
              uri={props.urls[index] ?? ""}
              name={props.names[index] ?? ""}
              width={pageWidth}
              offsetX={index * pageWidth}
              shouldDecode={isIndexWithinWindow(index, props.selectedIndex, 1)}
              onTap={() => props.onTapPage(index)}
              onLongPress={props.onLongPress}
              androidDisableSound={props.android_disableSound}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}
