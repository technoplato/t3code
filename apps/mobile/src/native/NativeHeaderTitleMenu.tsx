import type { ColorValue } from "react-native";
import type { StackHeaderMenuIOS } from "react-native-screens";

export interface NativeHeaderTitleMenuProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly menu: StackHeaderMenuIOS;
  readonly alignment?: "leading" | "center";
  readonly preferredWidth: number;
  readonly titleColor?: ColorValue | undefined;
  readonly subtitleColor?: ColorValue | undefined;
}

export function isNativeHeaderTitleMenuSupported(): boolean {
  return false;
}

export function NativeHeaderTitleMenu(_props: NativeHeaderTitleMenuProps) {
  return null;
}
