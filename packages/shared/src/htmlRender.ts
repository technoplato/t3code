import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
} from "./themePalettes.ts";
import { GENERIC_MIME_TYPES } from "./image.ts";
import {
  HOST_CONTEXT_CHANGED_METHOD,
  OPEN_LINK_METHOD,
  SIZE_CHANGED_METHOD,
  SHORTCUTS_METHOD,
  KEY_DOWN_METHOD,
  OPEN_IMAGE_METHOD,
  SELECTION_METHOD,
  THEME_FRAGMENT_KEY,
  CONTAIN_SCROLL_FRAGMENT_KEY,
  INERT_LINKS_FRAGMENT_KEY,
  FILE_PREVIEW_SCROLL_METHOD,
  FILE_PREVIEW_RESTORE_SCROLL_METHOD,
  FILE_PREVIEW_SCROLL_RESTORED_METHOD,
} from "./htmlRender/protocol.ts";
import {
  base as baseCss,
  bootstrap,
  escape,
  nativeOpenImage,
  selection,
  filePreviewScroll,
} from "./htmlRender/assets.generated.ts";
import { graphemeCutIndex } from "./String.ts";

export const HTML_RENDER_TOOL_NAME = "html_render";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
// A client fits the frame to the live page up to this height. It only stops a
// page that grows with its frame, since vh units are rejected at publish.
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;

export interface HtmlRenderReference {
  readonly attachmentId: string;
  readonly title: string;
  readonly height: number;
  readonly heights?: ReadonlyArray<readonly [width: number, height: number]>;
}

export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;

export const HTML_RENDER_COLUMN_WIDTH = 728;

const MAX_MEASURED_HEIGHTS = 24;

function readMeasuredHeights(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEASURED_HEIGHTS) {
    return undefined;
  }
  const heights = value.flatMap((entry) =>
    Array.isArray(entry) &&
    entry.length === 2 &&
    Number.isInteger(entry[0]) &&
    entry[0] >= 1 &&
    entry[0] <= 10_000 &&
    typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
      ? [[entry[0] as number, clampHtmlRenderFitHeight(Math.round(entry[1]))] as const]
      : [],
  );
  return heights.length === value.length
    ? [...heights].sort((left, right) => left[0] - right[0])
    : undefined;
}

export function readHtmlRenderReference(value: unknown): HtmlRenderReference | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { attachmentId, title, height, heights } = value as Record<string, unknown>;
  if (
    typeof attachmentId !== "string" ||
    attachmentId.length === 0 ||
    attachmentId.length > 256 ||
    typeof title !== "string" ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return undefined;
  }
  const measured = readMeasuredHeights(heights);
  return {
    attachmentId,
    title: title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
    height: clampHtmlRenderHeight(height),
    ...(measured === undefined ? {} : { heights: measured }),
  };
}

export function htmlRenderReferencesEqual(left: HtmlRenderReference, right: HtmlRenderReference) {
  return (
    left.attachmentId === right.attachmentId &&
    left.title === right.title &&
    left.height === right.height &&
    (left.heights ?? []).length === (right.heights ?? []).length &&
    (left.heights ?? []).every(
      ([width, height], index) =>
        right.heights?.[index]?.[0] === width && right.heights[index][1] === height,
    )
  );
}

// Use the taller neighboring measurement because breakpoints can select either height.
function measuredHeight(heights: NonNullable<HtmlRenderReference["heights"]>, width: number) {
  const above = heights.findIndex(([measuredWidth]) => measuredWidth >= width);
  if (above === -1) return heights[heights.length - 1]![1];
  const low = heights[above]![0] === width ? above : Math.max(0, above - 1);
  return Math.max(heights[low]![1], heights[above]![1]);
}

/** Mobile frames scroll internally and retain the smaller height limit. */
export function htmlRenderFrameHeight(reference: HtmlRenderReference, width: number) {
  const heights = reference.heights;
  if (heights === undefined || heights.length === 0) {
    return clampHtmlRenderHeight(reference.height);
  }
  const cap =
    measuredHeight(heights, HTML_RENDER_COLUMN_WIDTH) > reference.height
      ? reference.height
      : HTML_RENDER_MAX_HEIGHT;
  return clampHtmlRenderHeight(Math.min(cap, measuredHeight(heights, width)));
}

export const clampHtmlRenderFitHeight = (contentHeight: number) =>
  Math.min(HTML_RENDER_MAX_FIT_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(contentHeight)));

/** A fitted frame starts at the closest sampled width until the page reports its actual size. */
export function htmlRenderFitHeight(
  reference: HtmlRenderReference,
  width: number,
  contentHeight?: number,
) {
  if (contentHeight !== undefined) return clampHtmlRenderFitHeight(contentHeight);
  const heights = reference.heights;
  if (!heights?.length || width < heights[0]![0] || width > heights[heights.length - 1]![0]) {
    return htmlRenderFrameHeight(reference, width);
  }
  const nearest = heights.reduce((best, sample) =>
    Math.abs(sample[0] - width) < Math.abs(best[0] - width) ? sample : best,
  );
  return clampHtmlRenderFitHeight(nearest[1]);
}

export function htmlRenderFileName(title: string) {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/\p{Surrogate}$/u, "")
    .trim();
  return `${name || "Page"}.html`;
}

export function htmlRenderSvgFileName(label: string, fallbackTitle?: string, index?: number) {
  const raw = (label || fallbackTitle || "")
    .replace(/\.svg$/i, "")
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110)
    .replace(/\p{Surrogate}$/u, "")
    .trim();
  const base = raw || (index !== undefined ? `Graphic ${index + 1}` : "Graphic");
  return `${base}.svg`;
}

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}

export interface HtmlRenderFonts {
  readonly sans: string;
  readonly mono: string;
}

export const HTML_RENDER_DEFAULT_FONTS: HtmlRenderFonts = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  // Concrete names only: some engines alias `ui-monospace` to the proportional UI font.
  mono: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
};

/** Arial-metric substitutes keep measured wrapping close to client system fonts. */
export const HTML_RENDER_MEASURE_FONTS: HtmlRenderFonts = {
  sans: '"Liberation Sans", Arimo, Arial, Helvetica, sans-serif',
  mono: '"Liberation Mono", Cousine, Menlo, Consolas, monospace',
};

export interface HtmlRenderTheme {
  readonly appearance: ThemeAppearance;
  readonly variables: Readonly<Record<string, string>>;
}

const FIXED_COLORS = {
  light: {
    success: "#10b981",
    successForeground: "#047857",
    info: "#3b82f6",
    infoForeground: "#1d4ed8",
    chart: ["#0d9488", "#d97706", "#9333ea", "#e11d48", "#65a30d"],
  },
  dark: {
    success: "#10b981",
    successForeground: "#34d399",
    info: "#3b82f6",
    infoForeground: "#60a5fa",
    chart: ["#2dd4bf", "#fbbf24", "#c084fc", "#fb7185", "#a3e635"],
  },
} as const;

type Rgb = readonly [number, number, number];

function parseHexColor(color: string): Rgb | undefined {
  if (!/^#[0-9a-f]{6}$/iu.test(color)) return undefined;
  const channel = (offset: number) => Number.parseInt(color.slice(offset, offset + 2), 16);
  return [channel(1), channel(3), channel(5)];
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((value) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [first, second] = [luminance(a), luminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Moves `color` toward white or black until lines drawn with it reach WCAG's 3:1 on `background`. */
function graphicColorOn(color: string, background: string): string {
  const ink = parseHexColor(color);
  const paper = parseHexColor(background);
  if (ink === undefined || paper === undefined || contrastRatio(ink, paper) >= 3) return color;
  const target = contrastRatio([255, 255, 255], paper) >= contrastRatio([0, 0, 0], paper) ? 255 : 0;
  let mixed = ink;
  for (let step = 1; step <= 20 && contrastRatio(mixed, paper) < 3; step += 1) {
    const toward = (value: number) => Math.round(value + ((target - value) * step) / 20);
    mixed = [toward(ink[0]), toward(ink[1]), toward(ink[2])];
  }
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Uses app tokens, except --accent is the brand color rather than a neutral hover surface. */
export function htmlRenderTheme(
  colors: ThemeColors,
  appearance: ThemeAppearance,
  fonts: HtmlRenderFonts = HTML_RENDER_DEFAULT_FONTS,
): HtmlRenderTheme {
  const fixed = FIXED_COLORS[appearance];
  const accent = graphicColorOn(colors.accent, colors.canvas);
  return {
    appearance,
    variables: {
      "--background": colors.canvas,
      "--foreground": colors.text,
      "--muted": colors.muted,
      "--muted-foreground": colors.mutedForeground,
      "--card": colors.surface,
      "--card-foreground": colors.text,
      "--popover": colors.surfaceOverlay,
      "--popover-foreground": colors.text,
      "--secondary": colors.secondary,
      "--secondary-foreground": colors.secondaryForeground,
      "--border": colors.border,
      "--input": colors.input,
      "--ring": colors.focus,
      "--primary": colors.messageAction,
      "--primary-foreground": colors.messageActionForeground,
      "--accent": accent,
      "--accent-foreground": colors.accentForeground,
      "--accent-surface": colors.accentSurface,
      "--accent-surface-foreground": colors.accentSurfaceForeground,
      "--destructive": colors.error,
      "--destructive-foreground": colors.errorForeground,
      "--destructive-surface": colors.errorSurface,
      "--warning": colors.warning,
      "--warning-foreground": colors.warningForeground,
      "--warning-surface": colors.warningSurface,
      "--success": fixed.success,
      "--success-foreground": fixed.successForeground,
      "--info": fixed.info,
      "--info-foreground": fixed.infoForeground,
      "--code-background": colors.codeBackground,
      "--code-foreground": colors.codeForeground,
      "--chart-1": accent,
      ...Object.fromEntries(fixed.chart.map((color, index) => [`--chart-${index + 2}`, color])),
      "--radius": "0.625rem",
      "--font-sans": fonts.sans,
      "--font-mono": fonts.mono,
    },
  };
}

export const HTML_RENDER_THEME_GUIDE = [
  "Use theme CSS variables on :root, not fixed colors:",
  "--background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background",
  "(most have a matching -foreground; accent, destructive, and warning also have -surface),",
  "--chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
  "The base sheet sets background, text, and font.",
].join(" ");

export const HTML_RENDER_LAYOUT_GUIDE = [
  `Frame width is reply width (${HTML_RENDER_COLUMN_WIDTH}px desktop, ~360px phones), on the thread background.`,
  "Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding. This wins over any rule that sets a page background.",
  "T3 adds an overridable 8px html gutter for selection rings and shadows. Use fluid widths; wrap wide tables in overflow-x:auto divs.",
  "A box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights.",
  "Let content set height; vh or height:100% on html/body is rejected or loops.",
].join(" ");

const ARTIFACT_CAPABILITIES_METHOD = "t3/notifications/artifact-capabilities";
const EXPORT_ARTIFACT_METHOD = "t3/notifications/export-artifact";
const EXPORT_SVG_REQUEST_METHOD = "t3/export-svg";

export const HTML_RENDER_FULLSCREEN_PARAM = "t3-fullscreen";
export const HTML_RENDER_EXPORT_PARAM = "t3-export";

// Served with the fullscreen document so previously published pages get the bridge too.
export const HTML_RENDER_ESCAPE_SCRIPT = `<script>${escape}</script>`;

export function readHtmlRenderContentSize(data: unknown) {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== SIZE_CHANGED_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { height, width } = params as Record<string, unknown>;
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return undefined;
  return {
    height,
    width:
      typeof width === "number" && Number.isSafeInteger(width) && width > 0 ? width : undefined,
  };
}

export function readHtmlRenderContentHeight(data: unknown) {
  return readHtmlRenderContentSize(data)?.height;
}

const GROWTH_PAUSE_MS = 300;

/**
 * Holds the frame of a page that chases its height: for good once it keeps changing direction, or
 * until it shrinks or changes width once it keeps growing. A chasing page is quiet while the frame
 * pauses and grows right after; the second pause is longer, so steady growth cannot match both.
 */
export function htmlRenderHeightFollower() {
  let previous: number | undefined;
  let previousWidth: number | undefined;
  let direction = 0;
  let flips: number[] = [];
  let flipHeld = false;
  let grows: number[] = [];
  let chases = 0;
  let resumedAt = -Infinity;
  let pause: ReturnType<typeof setTimeout> | undefined;
  return (reported: number, width: number, apply: (height: number) => void) => {
    const now = performance.now();
    const paused = pause !== undefined;
    clearTimeout(pause);
    pause = undefined;
    if (flipHeld) return apply(previous!);
    // Changes count as the frame shows them, so a page past the fit cap is never held.
    const height = clampHtmlRenderFitHeight(reported);
    const shown = previous ?? height;
    const next = Math.sign(height - shown);
    const resized = width !== previousWidth;
    previousWidth = width;
    if (next !== 0 && next === -direction) {
      flips = [...flips.filter((at) => now - at < 1000), now];
      flipHeld = flips.length >= 4;
    }
    if (next !== 0) direction = next;
    if (flipHeld) {
      previous = Math.max(height, shown);
      return apply(previous);
    }
    if (resized || next < 0 || paused) {
      grows = [];
      chases = 0;
    } else if (next > 0) {
      if (chases === 2) return apply(shown);
      grows = [...grows.filter((at) => now - at < 2000), now];
      chases = now - resumedAt <= GROWTH_PAUSE_MS ? chases + 1 : 0;
      if (chases > 0 || grows.length >= 8) {
        if (chases < 2) {
          // oxlint-disable-next-line effecttsgo/global-timers -- runs in the browser, outside Effect
          pause = setTimeout(
            () => {
              pause = undefined;
              grows = [];
              resumedAt = performance.now();
              previous = height;
              apply(height);
            },
            GROWTH_PAUSE_MS * (chases + 1),
          );
        }
        return apply(shown);
      }
    }
    previous = height;
    apply(height);
  };
}

export function readHtmlRenderLinkRequest(data: unknown):
  | {
      readonly id: string | number;
      readonly url: string;
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
    }
  | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, id, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== OPEN_LINK_METHOD) return undefined;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { url, metaKey, ctrlKey } = params as Record<string, unknown>;
  return typeof url === "string" && /^https?:\/\//i.test(url)
    ? { id, url, metaKey: metaKey === true, ctrlKey: ctrlKey === true }
    : undefined;
}

interface HtmlRenderImage {
  readonly src: string;
  readonly name: string;
}

function isHtmlRenderImageSource(src: string): boolean {
  if (/^https?:\/\//i.test(src)) return true;
  if (!/^data:/i.test(src)) return false;
  const end = src.search(/[;,]/);
  if (end < 0) return false;
  // Browsers sniff the bytes of untyped or generic data URLs, so the page renders them.
  const mimeType = src.slice(5, end).trim().toLowerCase();
  return mimeType.startsWith("image/") || mimeType === "" || GENERIC_MIME_TYPES.has(mimeType);
}

function readHtmlRenderImage(src: unknown, name: unknown): HtmlRenderImage | undefined {
  if (typeof src !== "string" || !isHtmlRenderImageSource(src)) return undefined;
  const trimmed = typeof name === "string" ? name.trim() : "";
  // The page sends any alt text; never end the label inside a grapheme cluster.
  const characters = Array.from(trimmed);
  let end = 0;
  for (let units = 0; end < characters.length; end++) {
    units += characters[end]!.length;
    if (units > HTML_RENDER_MAX_TITLE_LENGTH) break;
  }
  const label = characters.slice(0, graphemeCutIndex(characters, end)).join("");
  return { src, name: label || "Image" };
}

/**
 * Published local images arrive as `data:image/` URLs. `images` and `index` carry the
 * page's other images; a page bootstrapped by an older server sends only `src` and `name`.
 */
export function readHtmlRenderImageRequest(
  data: unknown,
): { readonly images: ReadonlyArray<HtmlRenderImage>; readonly index: number } | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== OPEN_IMAGE_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { src, name, images, index } = params as Record<string, unknown>;
  const clicked = readHtmlRenderImage(src, name);
  if (clicked === undefined) return undefined;
  const gallery: HtmlRenderImage[] = [];
  let at = -1;
  if (Array.isArray(images)) {
    images.forEach((entry: unknown, position) => {
      if (typeof entry !== "object" || entry === null) return;
      const image = readHtmlRenderImage(
        (entry as Record<string, unknown>).src,
        (entry as Record<string, unknown>).name,
      );
      if (image === undefined) return;
      if (position === index) at = gallery.length;
      gallery.push(image);
    });
  }
  return at >= 0 && gallery[at]?.src === clicked.src
    ? { images: gallery, index: at }
    : { images: [clicked], index: 0 };
}

export function readHtmlRenderKeyDown(data: unknown):
  | {
      readonly key: string;
      readonly code: string;
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
      readonly shiftKey: boolean;
      readonly altKey: boolean;
      readonly repeat: boolean;
    }
  | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== KEY_DOWN_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat } = params as Record<
    string,
    unknown
  >;
  if (typeof key !== "string" || typeof code !== "string") return undefined;
  return {
    key,
    code,
    metaKey: metaKey === true,
    ctrlKey: ctrlKey === true,
    shiftKey: shiftKey === true,
    altKey: altKey === true,
    repeat: repeat === true,
  };
}

export interface HtmlRenderShortcut {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export function htmlRenderShortcutsMessage(
  shortcuts: ReadonlyArray<HtmlRenderShortcut>,
  blocked: ReadonlyArray<HtmlRenderShortcut>,
) {
  return { jsonrpc: "2.0", method: SHORTCUTS_METHOD, params: { shortcuts, blocked } } as const;
}

export function htmlRenderResult(id: string | number) {
  return { jsonrpc: "2.0", id, result: {} } as const;
}

export interface HtmlRenderSvgSummary {
  readonly index: number;
  readonly label: string;
  readonly fileName: string;
}

export interface HtmlRenderArtifactCapabilities {
  readonly svgCount: number;
  readonly svgs: ReadonlyArray<HtmlRenderSvgSummary>;
}

export interface HtmlRenderExportSvg {
  readonly index: number;
  readonly label: string;
  readonly fileName: string;
  readonly markup: string;
  readonly width: number;
  readonly height: number;
}

export interface HtmlRenderExportRequest {
  readonly trigger: "long-press" | "contextmenu" | "request";
  readonly requestId?: string | undefined;
  readonly clientX?: number | undefined;
  readonly clientY?: number | undefined;
  readonly svg?: HtmlRenderExportSvg | undefined;
  readonly pngDataUrl?: string | undefined;
  readonly image?: HtmlRenderImage | undefined;
  readonly svgs: ReadonlyArray<HtmlRenderSvgSummary>;
}

const MAX_SVG_EXPORT_CHARS = 10_000_000;
const MAX_PNG_DATA_URL_CHARS = 25_000_000;
const MAX_SVG_SUMMARIES = 32;

function clampLabel(raw: unknown, fallback: string): string {
  const trimmed = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!trimmed) return fallback;
  const characters = Array.from(trimmed);
  let end = 0;
  for (let units = 0; end < characters.length; end++) {
    units += characters[end]!.length;
    if (units > HTML_RENDER_MAX_TITLE_LENGTH) break;
  }
  return characters.slice(0, graphemeCutIndex(characters, end)).join("") || fallback;
}

function readSvgSummaries(value: unknown): ReadonlyArray<HtmlRenderSvgSummary> {
  if (!Array.isArray(value)) return [];
  const list: HtmlRenderSvgSummary[] = [];
  for (const entry of value) {
    if (list.length >= MAX_SVG_SUMMARIES) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { index, label } = entry as Record<string, unknown>;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 1000) {
      continue;
    }
    const cleanLabel = clampLabel(label, `Graphic ${index + 1}`);
    list.push({
      index,
      label: cleanLabel,
      fileName: htmlRenderSvgFileName(cleanLabel, undefined, index),
    });
  }
  return list;
}

function readExportSvg(value: unknown): HtmlRenderExportSvg | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { index, label, markup, width, height } = value as Record<string, unknown>;
  if (typeof markup !== "string" || markup.length === 0 || markup.length > MAX_SVG_EXPORT_CHARS) {
    return undefined;
  }
  const trimmed = markup.trimStart();
  if (!/^<(?:svg|\?xml)\b/i.test(trimmed)) return undefined;
  const safeIndex =
    typeof index === "number" && Number.isInteger(index) && index >= 0 && index <= 1000 ? index : 0;
  const cleanLabel = clampLabel(label, `Graphic ${safeIndex + 1}`);
  const safeWidth =
    typeof width === "number" && Number.isFinite(width) && width > 0 ? Math.round(width) : 0;
  const safeHeight =
    typeof height === "number" && Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
  return {
    index: safeIndex,
    label: cleanLabel,
    fileName: htmlRenderSvgFileName(cleanLabel, undefined, safeIndex),
    markup,
    width: safeWidth,
    height: safeHeight,
  };
}

export function readHtmlRenderArtifactCapabilities(
  data: unknown,
): HtmlRenderArtifactCapabilities | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== ARTIFACT_CAPABILITIES_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const svgs = readSvgSummaries((params as Record<string, unknown>).svgs);
  const rawCount = (params as Record<string, unknown>).svgCount;
  const svgCount =
    typeof rawCount === "number" && Number.isInteger(rawCount) && rawCount >= svgs.length
      ? rawCount
      : svgs.length;
  return { svgCount, svgs };
}

export function readHtmlRenderExportRequest(data: unknown): HtmlRenderExportRequest | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== EXPORT_ARTIFACT_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const record = params as Record<string, unknown>;
  const trigger = record.trigger;
  if (trigger !== "long-press" && trigger !== "contextmenu" && trigger !== "request") {
    return undefined;
  }
  const requestId =
    typeof record.requestId === "string" &&
    record.requestId.length > 0 &&
    record.requestId.length <= 128
      ? record.requestId
      : undefined;
  const clientX =
    typeof record.clientX === "number" && Number.isFinite(record.clientX)
      ? record.clientX
      : undefined;
  const clientY =
    typeof record.clientY === "number" && Number.isFinite(record.clientY)
      ? record.clientY
      : undefined;
  const svg = readExportSvg(record.svg);
  const pngDataUrl =
    typeof record.pngDataUrl === "string" &&
    record.pngDataUrl.length <= MAX_PNG_DATA_URL_CHARS &&
    /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/.test(record.pngDataUrl)
      ? record.pngDataUrl
      : undefined;
  const rawImage =
    typeof record.image === "object" && record.image !== null
      ? (record.image as Record<string, unknown>)
      : undefined;
  const image = rawImage ? readHtmlRenderImage(rawImage.src, rawImage.name) : undefined;
  const svgs = readSvgSummaries(record.svgs);
  return {
    trigger,
    ...(requestId !== undefined ? { requestId } : {}),
    ...(clientX !== undefined ? { clientX } : {}),
    ...(clientY !== undefined ? { clientY } : {}),
    ...(svg !== undefined ? { svg } : {}),
    ...(pngDataUrl !== undefined ? { pngDataUrl } : {}),
    ...(image !== undefined ? { image } : {}),
    svgs,
  };
}

export function htmlRenderExportSvgMessage(params: {
  readonly index: number;
  readonly format: "svg" | "png";
  readonly requestId: string;
}) {
  return {
    jsonrpc: "2.0",
    method: EXPORT_SVG_REQUEST_METHOD,
    params,
  } as const;
}

export function htmlRenderThemeFragment(theme: HtmlRenderTheme): string {
  return `#${THEME_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(theme))}`;
}

/** Appended after the theme fragment for a frame whose page must not scroll the host. */
export const HTML_RENDER_CONTAIN_SCROLL_FRAGMENT = `&${CONTAIN_SCROLL_FRAGMENT_KEY}`;

/** For a frame whose sandbox cannot open links such as `mailto:`; clicking one does nothing. */
export const HTML_RENDER_INERT_LINKS_FRAGMENT = `&${INERT_LINKS_FRAGMENT_KEY}`;

export function htmlRenderThemeMessage(theme: HtmlRenderTheme) {
  return {
    jsonrpc: "2.0",
    method: HOST_CONTEXT_CHANGED_METHOD,
    params: { theme: theme.appearance, styles: { variables: theme.variables } },
  } as const;
}

function rootRule(theme: HtmlRenderTheme): string {
  const declarations = Object.entries(theme.variables)
    .map(([name, value]) => `${name}:${value};`)
    .join("");
  return `:root{color-scheme:${theme.appearance};${declarations}}`;
}

/**
 * Shared in-page SVG discovery, standalone serialization (preserving resolved theme CSS variables
 * and document styles), PNG rasterization, and trigger bridge for both iframe and native WebView.
 */
const artifactExportBridge = (post: (message: string) => string, mode: "iframe" | "native") =>
  `(function(){` +
  `if(window.__t3ExportBridgeInstalled)return;window.__t3ExportBridgeInstalled=1;` +
  `var post=function(m){${post("m")};};` +
  `function clean(t){return String(t||"").replace(/\\s+/g," ").trim().slice(0,120);}` +
  `function isTopSvg(el){return !!(el&&el.tagName&&el.tagName.toLowerCase()==="svg"&&!(el.parentElement&&el.parentElement.closest&&el.parentElement.closest("svg")));}` +
  `function collectSvgs(){` +
  `var all=Array.prototype.slice.call(document.querySelectorAll("svg")).filter(isTopSvg);` +
  `var big=all.filter(function(el){var r=el.getBoundingClientRect();return Math.max(r.width,r.height)>=48;});` +
  `if(big.length>0)return big;` +
  `return all.filter(function(el){var r=el.getBoundingClientRect();return Math.max(r.width,r.height)>=20;});` +
  `}` +
  `function labelForSvg(svg,idx,total){` +
  `var tt=svg.querySelector(":scope > title");if(tt&&clean(tt.textContent))return clean(tt.textContent);` +
  `var al=clean(svg.getAttribute("aria-label")||svg.getAttribute("data-title")||svg.getAttribute("data-filename"));if(al)return al;` +
  `var cur=svg.parentElement;` +
  `for(var d=0;d<5&&cur&&cur!==document.body&&cur!==document.documentElement;d++,cur=cur.parentElement){` +
  `if(cur.querySelectorAll&&cur.querySelectorAll("svg").length>2)break;` +
  `var h=cur.querySelector("figcaption,h1,h2,h3,h4,.card-title,.title,.caption,header");` +
  `if(h&&!svg.contains(h)&&clean(h.textContent))return clean(h.textContent);` +
  `}` +
  `var dt=clean(document.title);if(dt)return total>1?dt+" "+(idx+1):dt;` +
  `return total>1?"Graphic "+(idx+1):"Graphic";` +
  `}` +
  `function summarize(list){return list.slice(0,${MAX_SVG_SUMMARIES}).map(function(svg,i){return {index:i,label:labelForSvg(svg,i,list.length)};});}` +
  `function resolvedRootVars(){` +
  `var names=Object.create(null);` +
  `var sheets=document.querySelectorAll("style");` +
  `for(var i=0;i<sheets.length;i++){` +
  `var txt=sheets[i].textContent||"";var m=txt.match(/--[a-zA-Z0-9_-]+/g);` +
  `if(m)for(var j=0;j<m.length;j++)names[m[j]]=1;` +
  `}` +
  `var cs=getComputedStyle(document.documentElement),out="";` +
  `for(var k in names){var v=cs.getPropertyValue(k).trim();if(v)out+=k+":"+v+";";}` +
  `return out;` +
  `}` +
  `function pageExtraCss(){` +
  `var parts=[],sheets=document.querySelectorAll("style");` +
  `for(var i=0;i<sheets.length;i++){` +
  `var el=sheets[i];if(el.id==="t3-theme"||el.id==="t3-native-style"||el.id==="t3-native-nested-style")continue;` +
  `var txt=(el.textContent||"").trim();if(txt)parts.push(txt);` +
  `}` +
  `return parts.join("\\n");` +
  `}` +
  `function serializeSvg(svg,idx,total){` +
  `var r=svg.getBoundingClientRect();` +
  `var c=svg.cloneNode(true);` +
  `c.setAttribute("xmlns","http://www.w3.org/2000/svg");` +
  `var rawHtml=c.outerHTML||"";` +
  `if(rawHtml.indexOf("xlink:href")!==-1)c.setAttribute("xmlns:xlink","http://www.w3.org/1999/xlink");` +
  `var vb=c.getAttribute("viewBox"),vbW=0,vbH=0;` +
  `if(vb){var vp=vb.trim().split(/[\\s,]+/).map(Number);if(vp.length===4&&vp[2]>0&&vp[3]>0){vbW=vp[2];vbH=vp[3];}}` +
  `var rw=Math.round(r.width)||Math.round(vbW)||800,rh=Math.round(r.height)||Math.round(vbH)||600;` +
  `if(!vb&&rw>0&&rh>0)c.setAttribute("viewBox","0 0 "+rw+" "+rh);` +
  `var wa=c.getAttribute("width"),ha=c.getAttribute("height");` +
  `if(!wa||/%$/.test(wa.trim()))c.setAttribute("width",String(Math.round(vbW||rw)));` +
  `if(!ha||/%$/.test(ha.trim()))c.setAttribute("height",String(Math.round(vbH||rh)));` +
  `var scs=getComputedStyle(svg),css="";` +
  `var rv=resolvedRootVars();if(rv)css+=":root{"+rv+"}";` +
  `css+="svg{color:"+scs.color+";font-family:"+scs.fontFamily+";}";` +
  `var extra=pageExtraCss();if(extra)css+="\\n"+extra;` +
  `if(css){var st=document.createElementNS("http://www.w3.org/2000/svg","style");st.textContent=css;c.insertBefore(st,c.firstChild);}` +
  `var xml='<?xml version="1.0" encoding="UTF-8"?>\\n'+new XMLSerializer().serializeToString(c);` +
  `return {index:idx,label:labelForSvg(svg,idx,total),markup:xml,width:Math.round(vbW||rw),height:Math.round(vbH||rh)};` +
  `}` +
  `function resolveOpaqueBg(el){` +
  `for(var n=el;n&&n.nodeType===1;n=n.parentElement){` +
  `var bg=getComputedStyle(n).backgroundColor;` +
  `if(bg&&bg!=="transparent"&&!/^rgba\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*0(?:\\.0+)?\\s*\\)$/.test(bg))return bg;` +
  `}` +
  `return getComputedStyle(document.documentElement).backgroundColor||"#ffffff";` +
  `}` +
  `function rasterizeSvgToPng(svg,exp,cb){` +
  `try{` +
  `var w=Math.max(1,exp.width||800),h=Math.max(1,exp.height||600);` +
  `var scale=Math.min(3,Math.max(1,Math.floor(2400/Math.max(w,h,1))));` +
  `var cw=Math.min(2400,Math.max(1,Math.round(w*scale))),ch=Math.min(2400,Math.max(1,Math.round(h*scale)));` +
  `var bytes=new TextEncoder().encode(exp.markup),bin="";` +
  `for(var i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);` +
  `var src="data:image/svg+xml;base64,"+btoa(bin);` +
  `var img=new Image();` +
  `img.onload=function(){` +
  `try{` +
  `var cv=document.createElement("canvas");cv.width=cw;cv.height=ch;` +
  `var ctx=cv.getContext("2d");if(!ctx){cb(null);return;}` +
  `ctx.fillStyle=resolveOpaqueBg(svg);ctx.fillRect(0,0,cw,ch);` +
  `ctx.drawImage(img,0,0,cw,ch);cb(cv.toDataURL("image/png"));` +
  `}catch(err){cb(null);}` +
  `};` +
  `img.onerror=function(){cb(null);};` +
  `img.src=src;` +
  `}catch(err){cb(null);}` +
  `}` +
  `var lastCap="";` +
  `function reportCaps(){` +
  `var list=collectSvgs(),s=summarize(list),sig=JSON.stringify(s);` +
  `if(sig===lastCap)return;lastCap=sig;` +
  `post({jsonrpc:"2.0",method:${JSON.stringify(ARTIFACT_CAPABILITIES_METHOD)},params:{svgCount:list.length,svgs:s}});` +
  `}` +
  `function handleExportRequest(idx,fmt,reqId){` +
  `var list=collectSvgs(),s=summarize(list);` +
  `var target=list[idx]||list[0];` +
  `if(!target){post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"request",requestId:reqId,svgs:s}});return;}` +
  `var actualIdx=list.indexOf(target);if(actualIdx<0)actualIdx=0;` +
  `var exp=serializeSvg(target,actualIdx,list.length);` +
  `if(fmt==="png"){` +
  `rasterizeSvgToPng(target,exp,function(png){` +
  `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"request",requestId:reqId,svg:exp,pngDataUrl:png||undefined,svgs:s}});` +
  `});` +
  `}else{` +
  `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"request",requestId:reqId,svg:exp,svgs:s}});` +
  `}` +
  `}` +
  `window.__t3ExportSvg=handleExportRequest;` +
  `window.addEventListener("message",function(e){` +
  `var d=e.data,p=d&&d.params;` +
  `if(!d||d.jsonrpc!=="2.0"||d.method!==${JSON.stringify(EXPORT_SVG_REQUEST_METHOD)}||!p)return;` +
  `handleExportRequest(typeof p.index==="number"?p.index:0,p.format==="png"?"png":"svg",typeof p.requestId==="string"?p.requestId:"");` +
  `});` +
  `if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",function(){reportCaps();setTimeout(reportCaps,400);});else{reportCaps();setTimeout(reportCaps,400);}` +
  `window.addEventListener("load",function(){reportCaps();setTimeout(reportCaps,400);});` +
  (mode === "iframe"
    ? `window.addEventListener("contextmenu",function(e){` +
      `var t=e.composedPath()[0];if(!t||t.nodeType!==1)return;` +
      `var svg=t.closest&&t.closest("svg");` +
      `while(svg&&svg.parentElement&&svg.parentElement.closest&&svg.parentElement.closest("svg"))svg=svg.parentElement.closest("svg");` +
      `if(!svg)return;` +
      `var sr=svg.getBoundingClientRect();if(Math.max(sr.width,sr.height)<16)return;` +
      `e.preventDefault();` +
      `var list=collectSvgs(),idx=list.indexOf(svg);if(idx<0){list=[svg].concat(list);idx=0;}` +
      `var exp=serializeSvg(svg,idx,list.length);` +
      `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"contextmenu",clientX:e.clientX,clientY:e.clientY,svg:exp,svgs:summarize(list)}});` +
      `});`
    : `var lpTimer=null,lpX=0,lpY=0,suppressClickUntil=0;` +
      `function clearLp(){if(lpTimer!==null){clearTimeout(lpTimer);lpTimer=null;}}` +
      `function findTargetSvg(t){` +
      `if(!t||t.nodeType!==1)return null;` +
      `var svg=t.closest&&t.closest("svg");` +
      `while(svg&&svg.parentElement&&svg.parentElement.closest&&svg.parentElement.closest("svg"))svg=svg.parentElement.closest("svg");` +
      `if(svg){var r=svg.getBoundingClientRect();if(Math.max(r.width,r.height)>=16)return svg;}` +
      `if(t.closest&&t.closest("input,textarea,select,a[href],button,pre,code"))return null;` +
      `var cur=t;` +
      `for(var d=0;d<4&&cur&&cur!==document.body&&cur!==document.documentElement;d++,cur=cur.parentElement){` +
      `var found=Array.prototype.slice.call(cur.querySelectorAll("svg")).filter(function(el){if(!isTopSvg(el))return false;var b=el.getBoundingClientRect();return Math.max(b.width,b.height)>=48;});` +
      `if(found.length===1)return found[0];` +
      `if(found.length>1)return null;` +
      `}` +
      `return null;` +
      `}` +
      `document.addEventListener("touchstart",function(e){` +
      `clearLp();if(e.touches.length!==1)return;` +
      `var touch=e.touches[0],t=e.composedPath()[0];` +
      `if(!t||t.nodeType!==1||t.closest("input,textarea,select"))return;` +
      `var svg=findTargetSvg(t),img=(!svg&&t.tagName==="IMG")?t:null;` +
      `if(!svg&&!img&&t.closest("p,li,pre,code,blockquote,td,th"))return;` +
      `lpX=touch.clientX;lpY=touch.clientY;` +
      `lpTimer=setTimeout(function(){` +
      `lpTimer=null;suppressClickUntil=Date.now()+600;` +
      `var list=collectSvgs(),s=summarize(list);` +
      `if(svg){` +
      `var idx=list.indexOf(svg);if(idx<0){list=[svg].concat(list);idx=0;s=summarize(list);}` +
      `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"long-press",svg:serializeSvg(svg,idx,list.length),svgs:s}});` +
      `}else if(img){` +
      `var u=img.currentSrc||img.src;` +
      `if(u)post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"long-press",image:{src:u,name:img.alt||img.title||""},svgs:s}});` +
      `}else if(list.length>0){` +
      `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"long-press",svg:list.length===1?serializeSvg(list[0],0,1):undefined,svgs:s}});` +
      `}else{` +
      `post({jsonrpc:"2.0",method:${JSON.stringify(EXPORT_ARTIFACT_METHOD)},params:{trigger:"long-press",svgs:s}});` +
      `}` +
      `},450);` +
      `},{passive:true});` +
      `document.addEventListener("touchmove",function(e){` +
      `if(lpTimer===null)return;` +
      `var touch=e.touches[0];` +
      `if(!touch||Math.hypot(touch.clientX-lpX,touch.clientY-lpY)>10)clearLp();` +
      `},{passive:true});` +
      `document.addEventListener("touchend",clearLp,{passive:true});` +
      `document.addEventListener("touchcancel",clearLp,{passive:true});` +
      `window.addEventListener("scroll",clearLp,{passive:true});` +
      `window.addEventListener("click",function(e){if(Date.now()<suppressClickUntil){e.preventDefault();e.stopPropagation();}},true);`) +
  `})();`;

/** Appended by the server when serving inline HTML renders so previously published pages get SVG export too. */
export const HTML_RENDER_EXPORT_SCRIPT = `<script>if(window.parent!==window){${artifactExportBridge(
  (message) => `window.parent.postMessage(${message},"*")`,
  "iframe",
)}}</script>`;

/**
 * A native WebView loads the render as its top page, where the bootstrap's frame bridge stays off.
 * Inject this there and read its messages with `readHtmlRenderImageRequest`.
 */
export const HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT = `${nativeOpenImage}true;`;

/**
 * Native WebView bridge for SVG long-press download, artifact capability discovery, and on-demand
 * SVG/PNG export. Safe to inject in both inline (nested) and fullscreen native WebViews.
 */
export const HTML_RENDER_NATIVE_EXPORT_SCRIPT = `(function(){var st=document.getElementById("t3-native-style");if(!st){st=document.createElement("style");st.id="t3-native-style";st.textContent="svg{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;}";(document.head||document.documentElement).appendChild(st);}${artifactExportBridge((message) => `window.ReactNativeWebView.postMessage(JSON.stringify(${message}))`, "native")}})();true;`;

/**
 * Measures intrinsic content height (without viewport-height feedback loops so rotation can shrink
 * cleanly) and horizontal overflow for inline native WebViews. Keeps root vertical overflow disabled
 * while fitted under `HTML_RENDER_MAX_FIT_HEIGHT` so the outer feed scroll view keeps all vertical
 * gestures.
 */
export const HTML_RENDER_NATIVE_MEASURE_SCRIPT = `(function(){if(window.__t3NativeMeasureInstalled)return;window.__t3NativeMeasureInstalled=1;var lastH=0,lastO="";var st=document.getElementById("t3-native-nested-style");if(!st){st=document.createElement("style");st.id="t3-native-nested-style";st.textContent="html,body{overscroll-behavior:none;}";(document.head||document.documentElement).appendChild(st);}function measureHeight(){var d=document.documentElement,b=document.body,cs=getComputedStyle(d);var padTop=parseFloat(cs.paddingTop)||0,padBot=parseFloat(cs.paddingBottom)||0;var bodyRectH=b?b.getBoundingClientRect().height:0;var bodyScrollH=b?b.scrollHeight:0;var bodyH=Math.max(bodyRectH,bodyScrollH)+padTop+padBot;var docRectH=d.getBoundingClientRect().height;var raw=d.scrollHeight>d.clientHeight+1?Math.max(d.scrollHeight,bodyH):Math.max(bodyH,docRectH);return Math.ceil(raw);}function report(){var d=document.documentElement,b=document.body;var h=measureHeight();if(h>0&&h!==lastH){lastH=h;window.ReactNativeWebView.postMessage(JSON.stringify({jsonrpc:"2.0",method:${JSON.stringify(SIZE_CHANGED_METHOD)},params:{height:h}}));}var overY=h>${HTML_RENDER_MAX_FIT_HEIGHT};d.style.overflowY=overY?"":"hidden";var overX=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1;var sig=overX+","+overY;if(sig!==lastO){lastO=sig;window.ReactNativeWebView.postMessage(JSON.stringify({type:"t3-html-render-overflow",x:overX,y:overY}));}}report();if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);window.addEventListener("load",report);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(report);})();true;`;

// The tag patterns below stop at the next `<` outside a quoted value, so matching stays linear in
// the length of the document.
function hasViewportMeta(markup: string): boolean {
  for (const [, attrs = ""] of markup.matchAll(/<meta(?=[\s/])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi)) {
    for (const [, attrName, doubleQuoted, singleQuoted, unquoted] of attrs.matchAll(
      /([^\s"'/<=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
    )) {
      if (attrName?.toLowerCase() === "name") {
        const value = doubleQuoted ?? singleQuoted ?? unquoted;
        if (value?.toLowerCase() === "viewport") return true;
        break;
      }
    }
  }
  return false;
}

function bootstrapMarkup(markup: string): string {
  const dark = htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark");
  const light = htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light");
  const defaultCss = `${rootRule(dark)}@media (prefers-color-scheme: light){${rootRule(light)}}`;
  return [
    /<meta\s[^<>]*charset/i.test(markup.slice(0, 4096)) ? "" : '<meta charset="utf-8">',
    hasViewportMeta(markup)
      ? ""
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="t3-theme">${defaultCss}</style>`,
    `<style>${baseCss}</style>`,
    `<script>${bootstrap}</script>`,
  ].join("");
}

// Blank inert content without shifting offsets so it cannot receive the bootstrap.
const blankNonMarkup = (html: string) => {
  const scan = html.replace(
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
    (match) => " ".repeat(match.length),
  );
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let at = 0;
  for (const match of scan.matchAll(/<(\/?)template(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?\/?>/gi)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index;
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length;
      parts.push(scan.slice(at, start), " ".repeat(end - start));
      at = end;
    }
  }
  if (depth > 0) {
    parts.push(scan.slice(at, start), " ".repeat(scan.length - start));
    at = scan.length;
  }
  parts.push(scan.slice(at));
  return parts.join("");
};

export function injectHtmlRenderBootstrap(html: string): string {
  const scan = blankNonMarkup(html);
  const markup = bootstrapMarkup(scan);
  const headOpen = /<head(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return html.slice(0, at) + markup + html.slice(at);
  }
  const htmlOpen = /<html(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) {
    const at = doctype[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  return `<!doctype html><head>${markup}</head>${html}`;
}

export interface FilePreviewScroll {
  readonly x: number;
  readonly y: number;
}

/**
 * Appended after a served workspace page so it lands at the end of the body without changing
 * the doctype. A preview frame is an opaque origin, so only the page can report and restore its
 * scroll position across the reload that follows each workspace change.
 */
export const FILE_PREVIEW_SCROLL_SCRIPT = `<script>${filePreviewScroll}</script>`;

export function readFilePreviewScroll(data: unknown): FilePreviewScroll | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== FILE_PREVIEW_SCROLL_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { x, y } = params as Record<string, unknown>;
  return typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)
    ? { x, y }
    : undefined;
}

export function isFilePreviewScrollRestored(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as Record<string, unknown>).jsonrpc === "2.0" &&
    (data as Record<string, unknown>).method === FILE_PREVIEW_SCROLL_RESTORED_METHOD
  );
}

export function filePreviewRestoreScrollMessage(scroll: FilePreviewScroll) {
  return {
    jsonrpc: "2.0",
    method: FILE_PREVIEW_RESTORE_SCROLL_METHOD,
    params: { x: scroll.x, y: scroll.y },
  } as const;
}

export const HTML_RENDER_SELECTION_PARAM = "t3-selection";
export const HTML_RENDER_SELECTION_SCRIPT = `<script>${selection}</script>`;
export const HTML_RENDER_NATIVE_SELECTION_SCRIPT = `${selection}true;`;

export function readHtmlRenderSelection(data: unknown) {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== SELECTION_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { text, left, right, top, bottom } = params as Record<string, unknown>;
  if (
    typeof text !== "string" ||
    text.length > 8001 ||
    typeof left !== "number" ||
    !Number.isFinite(left) ||
    typeof top !== "number" ||
    !Number.isFinite(top) ||
    typeof bottom !== "number" ||
    !Number.isFinite(bottom)
  )
    return undefined;
  if (!text.trim()) return null;
  return {
    text,
    left,
    // Older servers inject a script that does not report it.
    right: typeof right === "number" && Number.isFinite(right) ? right : undefined,
    top,
    bottom,
  };
}

/** Whether a selection message was sent because the page scrolled, not because it lost focus. */
export function isHtmlRenderSelectionScrolled(data: unknown): boolean {
  return (
    readHtmlRenderSelection(data) === null &&
    (data as { params: Record<string, unknown> }).params.scrolled === true
  );
}
