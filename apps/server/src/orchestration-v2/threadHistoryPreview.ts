import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";

const DEFAULT_MAX_PREVIEW_CHARS = 260;

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const MARKDOWN_IMAGE_RE = /!\[([^\]\n]*)\]\([^)\s]*\)/g;
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\([^)\s]*\)/g;
const FENCE_LINE_RE = /^\s*(?:`{3,}|~{3,})[^\n]*$/gm;
const HORIZONTAL_RULE_RE = /^\s*(?:[-*_]\s*){3,}$/gm;
const HEADING_PREFIX_RE = /^\s{0,3}#{1,6}\s+/gm;
const BLOCKQUOTE_PREFIX_RE = /^\s{0,3}(?:>\s?)+/gm;
const LIST_MARKER_RE = /^\s*(?:[-*+]|\d+[.)])\s+/gm;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const BOLD_STAR_RE = /\*\*([^*\n]+)\*\*/g;
const BOLD_UNDERSCORE_RE = /(^|[\s([{"'])__([^_\n]+)__(?=$|[\s.,;:!?)\]}"'])/g;
const STRIKETHROUGH_RE = /~~([^~\n]+)~~/g;
const ITALIC_STAR_RE = /\*([^*\n]+)\*/g;
const ITALIC_UNDERSCORE_RE = /(^|[\s([{"'])_([^_\n]+)_(?=$|[\s.,;:!?)\]}"'])/g;

/**
 * Converts a stored markdown/citation message into a compact plain-text preview suitable for
 * 2–3 lines in the thread history menu.
 */
export function formatThreadHistoryPreviewText(
  rawText: string,
  maxChars = DEFAULT_MAX_PREVIEW_CHARS,
): string {
  const cleaned = assistantCitationsToPlainText(rawText)
    .replace(HTML_COMMENT_RE, " ")
    .replace(MARKDOWN_IMAGE_RE, (_match, alt: string) => alt.trim())
    .replace(MARKDOWN_LINK_RE, (_match, label: string) => label.replace(/\\([*_])/g, "$1"))
    .replace(FENCE_LINE_RE, "")
    .replace(HORIZONTAL_RULE_RE, "")
    .replace(HEADING_PREFIX_RE, "")
    .replace(BLOCKQUOTE_PREFIX_RE, "")
    .replace(LIST_MARKER_RE, "")
    .replace(INLINE_CODE_RE, "$1")
    .replace(BOLD_STAR_RE, "$1")
    .replace(BOLD_UNDERSCORE_RE, "$1$2")
    .replace(STRIKETHROUGH_RE, "$1")
    .replace(ITALIC_STAR_RE, "$1")
    .replace(ITALIC_UNDERSCORE_RE, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxChars) {
    return cleaned;
  }

  const slice = cleaned.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-\s]+$/, "")}…`;
}
