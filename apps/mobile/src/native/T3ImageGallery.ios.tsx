import { requireNativeView } from "expo";
import type {
  NativeSyntheticEvent,
  PressableProps,
  StyleProp,
  ViewProps,
  ViewStyle,
} from "react-native";

interface NativeImageGalleryProps extends ViewProps {
  readonly urls: readonly string[];
  readonly names: readonly string[];
  readonly sourceIdentifiers: readonly string[];
  readonly selectedIndex: number;
  readonly onPageChange?: (event: NativeSyntheticEvent<{ readonly index: number }>) => void;
  readonly onTapPage?: (event: NativeSyntheticEvent<{ readonly index: number }>) => void;
}

const NativeImageGallery = requireNativeView<NativeImageGalleryProps>(
  "T3NativeControls",
  "ImageGallery",
);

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

export function T3ImageGallery(props: T3ImageGalleryProps) {
  return (
    <NativeImageGallery
      urls={props.urls}
      names={props.names}
      sourceIdentifiers={props.sourceIdentifiers}
      selectedIndex={props.selectedIndex}
      onPageChange={(event) => props.onPageChange(event.nativeEvent.index)}
      onTapPage={(event) => props.onTapPage(event.nativeEvent.index)}
      style={props.style ?? { flex: 1 }}
    />
  );
}
