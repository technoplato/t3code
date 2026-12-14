import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";

const DEFAULT_MAX_PREVIEW_CHARS = 260;
export const HISTORY_USER_PREVIEW_MAX_CHARS = 900;
export const HISTORY_ASSISTANT_PREVIEW_MAX_CHARS = 1200;
const HISTORY_ACTIVITY_MAX_CHARS = 220;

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

function readRecordString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Produces a concise one-line description of a thread's latest active turn item for the
 * desktop History dialog ("what's currently being done").
 */
export function summarizeThreadHistoryTurnItem(type: string, payloadJson: string): string | null {
  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    payload = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  switch (type) {
    case "command_execution": {
      const input = readRecordString(payload, "input");
      if (!input) return null;
      const firstLine = input.split(/\r?\n/u, 1)[0]?.trim() ?? input;
      return formatThreadHistoryPreviewText(`Running: ${firstLine}`, HISTORY_ACTIVITY_MAX_CHARS);
    }
    case "file_change": {
      const fileName = readRecordString(payload, "fileName");
      if (!fileName) return null;
      return formatThreadHistoryPreviewText(`Editing ${fileName}`, HISTORY_ACTIVITY_MAX_CHARS);
    }
    case "file_search": {
      const pattern = readRecordString(payload, "pattern") ?? readRecordString(payload, "query");
      return formatThreadHistoryPreviewText(
        pattern ? `Searching files: ${pattern}` : "Searching files",
        HISTORY_ACTIVITY_MAX_CHARS,
      );
    }
    case "web_search": {
      const patterns = Array.isArray(payload.patterns)
        ? payload.patterns.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : [];
      return formatThreadHistoryPreviewText(
        patterns.length > 0 ? `Web search: ${patterns[0]}` : "Searching the web",
        HISTORY_ACTIVITY_MAX_CHARS,
      );
    }
    case "dynamic_tool": {
      const toolName = readRecordString(payload, "toolName");
      const inputObj =
        typeof payload.input === "object" && payload.input !== null && !Array.isArray(payload.input)
          ? (payload.input as Record<string, unknown>)
          : null;
      const summary =
        (inputObj &&
          (readRecordString(inputObj, "toolSummary") ??
            readRecordString(inputObj, "CommandLine") ??
            readRecordString(inputObj, "Path") ??
            readRecordString(inputObj, "query"))) ||
        null;
      if (summary && toolName) {
        return formatThreadHistoryPreviewText(
          `${toolName}: ${summary}`,
          HISTORY_ACTIVITY_MAX_CHARS,
        );
      }
      if (summary) return formatThreadHistoryPreviewText(summary, HISTORY_ACTIVITY_MAX_CHARS);
      return toolName ? formatThreadHistoryPreviewText(toolName, HISTORY_ACTIVITY_MAX_CHARS) : null;
    }
    case "reasoning": {
      const text = readRecordString(payload, "text");
      if (!text) return null;
      const formatted = formatThreadHistoryPreviewText(text, HISTORY_ACTIVITY_MAX_CHARS);
      return formatted.length > 0 ? `Thinking: ${formatted}` : null;
    }
    case "proposed_plan": {
      const markdown = readRecordString(payload, "markdown");
      if (!markdown) return "Drafting plan";
      return formatThreadHistoryPreviewText(`Planning: ${markdown}`, HISTORY_ACTIVITY_MAX_CHARS);
    }
    default:
      return null;
  }
}
