import {
  resolveMobileComposerTypography,
  type MobileComposerTypography,
} from "@t3tools/client-runtime/composer-scaling";
import { Platform, useWindowDimensions } from "react-native";

import { resolveScaledTextRole } from "../../../lib/appearancePreferences";
import { MOBILE_TYPOGRAPHY } from "../../../lib/typography";
import { useAppearancePreferences } from "./AppearancePreferencesProvider";

export interface ScaledTextRole {
  readonly fontSize: number;
  readonly lineHeight: number;
}

/** Avoid CSS-variable subscriptions so palette-only setTheme calls remain native-only. */
export function useScaledTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const { appearance } = useAppearancePreferences();
  return resolveScaledTextRole(role, appearance.baseFontSize);
}

export function useComposerTextMetrics(): MobileComposerTypography {
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  return resolveMobileComposerTypography({
    baseFontSize: appearance.baseFontSize,
    fontScale,
    os: Platform.OS,
    defaultFontSize: MOBILE_TYPOGRAPHY.body.fontSize,
    defaultLineHeight: MOBILE_TYPOGRAPHY.body.lineHeight,
  });
}

export function useComposerTextRole(): ScaledTextRole {
  const metrics = useComposerTextMetrics();
  return { fontSize: metrics.fontSize, lineHeight: metrics.lineHeight };
}
