import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { mSource, msg, type M } from "gt-i18n";
import { imageMimeType } from "@t3tools/shared/image";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { extractMarkdownLinkHrefs, parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { fileBasename } from "@t3tools/shared/path";

import { classifyMarkdownImageSource } from "./markdownImages.ts";
import { resolveMediaSource, type MediaSourceResource } from "./mediaSource.ts";

export type ThreadArtifactKind = "image" | "code" | "diagram" | "markdown";
export type ThreadArtifactFilter = "all" | ThreadArtifactKind;

export type ThreadArtifactImageSource =
  | {
      readonly _tag: "attachment";
      readonly environmentId: EnvironmentId;
      readonly attachment: ChatAttachment;
      readonly resource: Extract<AssetResource, { readonly _tag: "attachment" }>;
    }
  | {
      readonly _tag: "media-file";
      readonly environmentId: EnvironmentId;
      readonly resource: MediaSourceResource;
      readonly srcFragment: string;
      readonly path: string;
    }
  | {
      readonly _tag: "tool-output-image";
      readonly environmentId: EnvironmentId;
      readonly resource: Extract<AssetResource, { readonly _tag: "tool-output-image" }>;
    }
  | {
      readonly _tag: "direct";
      readonly uri: string;
      readonly srcFragment: string;
    };

export interface ThreadArtifactBase {
  readonly id: string;
  readonly kind: ThreadArtifactKind;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly messageId?: MessageId | undefined;
  readonly role: "user" | "assistant" | "system";
  readonly createdAt: string;
}

export interface ThreadImageArtifact extends ThreadArtifactBase {
  readonly kind: "image";
  readonly mimeType: string;
  readonly source: ThreadArtifactImageSource;
}

export interface ThreadCodeArtifact extends ThreadArtifactBase {
  readonly kind: "code";
  readonly sourceType: "block" | "file" | "attachment";
  readonly language: string;
  readonly code?: string | undefined;
  readonly path?: string | undefined;
  readonly attachment?: ChatAttachment | undefined;
  readonly lineCount?: number | undefined;
  readonly preview?: string | undefined;
}

export interface ThreadDiagramArtifact extends ThreadArtifactBase {
  readonly kind: "diagram";
  readonly format: "mermaid" | "svg" | "ascii" | "file";
  readonly language: string;
  readonly content?: string | undefined;
  readonly path?: string | undefined;
  readonly attachment?: ChatAttachment | undefined;
}

export interface ThreadMarkdownArtifact extends ThreadArtifactBase {
  readonly kind: "markdown";
  readonly sourceType: "file" | "attachment" | "block" | "plan";
  readonly content?: string | undefined;
  readonly path?: string | undefined;
  readonly attachment?: ChatAttachment | undefined;
  readonly lineCount?: number | undefined;
  readonly preview?: string | undefined;
}

export type ThreadArtifact =
  | ThreadImageArtifact
  | ThreadCodeArtifact
  | ThreadDiagramArtifact
  | ThreadMarkdownArtifact;

export interface ThreadArtifactMessageInput {
  readonly id: MessageId;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
}

export interface ThreadArtifactWorkImageInput {
  readonly id: string;
  readonly createdAt: string;
  readonly messageId?: MessageId | undefined;
  readonly viewedImagePath?: string | null | undefined;
  readonly outputImages?:
    | ReadonlyArray<Extract<AssetResource, { readonly _tag: "tool-output-image" }>>
    | undefined;
}

export interface ThreadArtifactPlanInput {
  readonly id: string;
  readonly title?: string | null | undefined;
  readonly markdown: string;
  readonly createdAt: string;
  readonly messageId?: MessageId | undefined;
}

export interface ExtractThreadArtifactsInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly messages: ReadonlyArray<ThreadArtifactMessageInput>;
  readonly workImages?: ReadonlyArray<ThreadArtifactWorkImageInput> | undefined;
  readonly plans?: ReadonlyArray<ThreadArtifactPlanInput> | undefined;
}

const DIAGRAM_FENCE_LANGUAGES = new Set([
  "mermaid",
  "mmd",
  "svg",
  "graphviz",
  "dot",
  "plantuml",
  "puml",
  "d2",
  "ascii",
]);

const MARKDOWN_FENCE_LANGUAGES = new Set(["markdown", "md", "mdx"]);

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".markdown"]);
const DIAGRAM_EXTENSIONS = new Set([".mmd", ".mermaid"]);
const BINARY_NON_CODE_EXTENSIONS = new Set([
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".dmg",
  ".pkg",
  ".ipa",
  ".apk",
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".mp4",
  ".mov",
  ".webm",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
]);

const BOX_DRAWING_RE = /[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬]/g;

interface FencedCodeBlock {
  readonly language: string;
  readonly content: string;
}

function extensionOf(pathOrName: string): string {
  const base = fileBasename(pathOrName);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot).toLowerCase() : "";
}

function languageFromExtension(ext: string): string {
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".jsx":
      return "jsx";
    case ".swift":
      return "swift";
    case ".rs":
      return "rust";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".json":
    case ".jsonc":
      return "json";
    case ".yaml":
    case ".yml":
      return "yaml";
    case ".toml":
      return "toml";
    case ".sh":
    case ".zsh":
    case ".bash":
      return "bash";
    case ".css":
      return "css";
    case ".html":
    case ".htm":
      return "html";
    case ".sql":
      return "sql";
    case ".c":
    case ".h":
      return "c";
    case ".cpp":
    case ".cc":
    case ".hpp":
      return "cpp";
    case ".m":
    case ".mm":
      return "objc";
    case ".kt":
    case ".kts":
      return "kotlin";
    case ".rb":
      return "ruby";
    case ".java":
      return "java";
    case ".xml":
      return "xml";
    default:
      return ext.startsWith(".") ? ext.slice(1) : "text";
  }
}

/** Extracts fenced code blocks (backticks or tildes) without pulling in a full AST parser. */
function extractFencedCodeBlocks(markdown: string): ReadonlyArray<FencedCodeBlock> {
  if (!markdown.includes("```") && !markdown.includes("~~~")) return [];
  const lines = markdown.split(/\r?\n/);
  const blocks: FencedCodeBlock[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let language = "";
  let buffer: string[] = [];

  for (const line of lines) {
    if (fenceChar === null) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1]!;
        const info = (openMatch[2] ?? "").trim();
        // Backtick info strings cannot contain backticks in CommonMark.
        if (marker[0] === "`" && info.includes("`")) continue;
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
        language = (info.split(/\s+/)[0] ?? "").toLowerCase();
        buffer = [];
      }
      continue;
    }

    const closeMatch =
      fenceChar === "`" ? /^\s{0,3}(`{3,})\s*$/.exec(line) : /^\s{0,3}(~{3,})\s*$/.exec(line);
    if (closeMatch && closeMatch[1]!.length >= fenceLen) {
      blocks.push({ language, content: buffer.join("\n") });
      fenceChar = null;
      fenceLen = 0;
      language = "";
      buffer = [];
      continue;
    }
    buffer.push(line);
  }

  return blocks;
}

/** Extracts markdown image URLs `![alt](dest)` and HTML `<img src="...">` outside fenced code. */
function extractMarkdownImageEmbeds(
  markdown: string,
): ReadonlyArray<{ readonly href: string; readonly alt: string }> {
  if (!markdown.includes("![") && !/<img[\s>]/i.test(markdown)) return [];
  const stripped = stripFencedCodeBlocks(markdown);
  const results: Array<{ readonly href: string; readonly alt: string }> = [];
  const mdImageRe = /!\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of stripped.matchAll(mdImageRe)) {
    const rawHref = (match[2] ?? "").trim();
    const href =
      rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1).trim() : rawHref;
    if (href.length > 0) {
      results.push({ href, alt: (match[1] ?? "").trim() });
    }
  }
  const htmlImgRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
  for (const match of stripped.matchAll(htmlImgRe)) {
    const href = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!href) continue;
    const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(match[0]);
    results.push({ href, alt: (altMatch?.[1] ?? altMatch?.[2] ?? "").trim() });
  }
  return results;
}

function stripFencedCodeBlocks(markdown: string): string {
  if (!markdown.includes("```") && !markdown.includes("~~~")) return markdown;
  const lines = markdown.split(/\r?\n/);
  const kept: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1]!;
        const info = (openMatch[2] ?? "").trim();
        if (marker[0] !== "`" || !info.includes("`")) {
          fenceChar = marker[0] as "`" | "~";
          fenceLen = marker.length;
          continue;
        }
      }
      kept.push(line);
      continue;
    }
    const closeMatch =
      fenceChar === "`" ? /^\s{0,3}(`{3,})\s*$/.exec(line) : /^\s{0,3}(~{3,})\s*$/.exec(line);
    if (closeMatch && closeMatch[1]!.length >= fenceLen) {
      fenceChar = null;
      fenceLen = 0;
    }
  }
  return kept.join("\n");
}

function looksLikeAsciiDiagram(content: string): boolean {
  const matches = content.match(BOX_DRAWING_RE);
  return matches !== null && matches.length >= 6;
}

function firstMeaningfulLine(text: string, maxLen = 72): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.replace(/^#+\s*/, "").trim();
    if (trimmed.length === 0) continue;
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
  }
  return "";
}

function makeSnippet(text: string, maxLines = 4, maxChars = 220): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line, index, all) => line.trim().length > 0 || (index > 0 && index < all.length - 1))
    .slice(0, maxLines);
  const joined = lines.join("\n").trim();
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

function imageSourceKey(source: ThreadArtifactImageSource): string {
  switch (source._tag) {
    case "attachment":
      return `attachment:${source.environmentId}:${source.resource.attachmentId}`;
    case "media-file":
      return `media-file:${source.environmentId}:${source.resource.threadId}:${source.resource.path}`;
    case "tool-output-image":
      return `tool-output-image:${source.environmentId}:${source.resource.threadId}:${source.resource.itemId}:${source.resource.index}`;
    case "direct":
      return `direct:${source.uri}`;
  }
}

export function extractThreadArtifacts(
  input: ExtractThreadArtifactsInput,
): ReadonlyArray<ThreadArtifact> {
  const artifacts: ThreadArtifact[] = [];
  const seenImages = new Set<string>();
  const seenFiles = new Set<string>();
  const seenPlans = new Set<string>();
  let blockOrdinal = 0;

  const pushImage = (item: Omit<ThreadImageArtifact, "id">) => {
    const key = imageSourceKey(item.source);
    if (seenImages.has(key)) return;
    seenImages.add(key);
    artifacts.push({ ...item, id: `image:${key}` });
  };

  const pushImageFromHref = (
    href: string,
    meta: {
      readonly alt?: string | undefined;
      readonly messageId?: MessageId | undefined;
      readonly role: "user" | "assistant" | "system";
      readonly createdAt: string;
      readonly imageEmbed?: boolean | undefined;
    },
  ): boolean => {
    const media = resolveMediaSource(href, {
      threadId: input.threadId,
      workspaceRoot: input.workspaceRoot,
      imageEmbed: meta.imageEmbed,
    });
    if (media === null || media.kind !== "image" || media.access === "unavailable") return false;
    const title = meta.alt && meta.alt.length > 0 ? meta.alt : media.name;
    const source: ThreadArtifactImageSource =
      media.access === "direct"
        ? { _tag: "direct", uri: media.uri, srcFragment: media.srcFragment }
        : {
            _tag: "media-file",
            environmentId: input.environmentId,
            resource: media.resource,
            srcFragment: media.srcFragment,
            path: media.resource.path,
          };
    pushImage({
      kind: "image",
      title,
      subtitle: media.name !== title ? media.name : undefined,
      mimeType: media.mimeType,
      source,
      messageId: meta.messageId,
      role: meta.role,
      createdAt: meta.createdAt,
    });
    return true;
  };

  for (const message of input.messages) {
    // 1. Message attachments
    for (const attachment of message.attachments ?? []) {
      const detectedImageMime = imageMimeType(attachment);
      if (attachment.type === "image" || detectedImageMime !== null) {
        pushImage({
          kind: "image",
          title: attachment.name,
          mimeType: detectedImageMime ?? attachment.mimeType,
          source: {
            _tag: "attachment",
            environmentId: input.environmentId,
            attachment,
            resource: {
              _tag: "attachment",
              attachmentId: attachment.id,
              fileName: attachment.name,
              mimeType: detectedImageMime ?? attachment.mimeType,
            },
          },
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
        continue;
      }

      const ext = extensionOf(attachment.name);
      if (MARKDOWN_EXTENSIONS.has(ext) || attachment.mimeType.toLowerCase().includes("markdown")) {
        artifacts.push({
          id: `markdown:attachment:${attachment.id}`,
          kind: "markdown",
          sourceType: "attachment",
          title: attachment.name,
          attachment,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      } else if (DIAGRAM_EXTENSIONS.has(ext)) {
        artifacts.push({
          id: `diagram:attachment:${attachment.id}`,
          kind: "diagram",
          format: "file",
          language: "mermaid",
          title: attachment.name,
          attachment,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      } else if (!BINARY_NON_CODE_EXTENSIONS.has(ext)) {
        artifacts.push({
          id: `code:attachment:${attachment.id}`,
          kind: "code",
          sourceType: "attachment",
          language: languageFromExtension(ext),
          title: attachment.name,
          attachment,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      }
    }

    // 2. Embedded markdown / HTML images
    for (const embed of extractMarkdownImageEmbeds(message.text)) {
      pushImageFromHref(embed.href, {
        alt: embed.alt,
        messageId: message.id,
        role: message.role,
        createdAt: message.createdAt,
        imageEmbed: true,
      });
    }

    // 3. Fenced blocks (diagrams, markdown, code)
    for (const block of extractFencedCodeBlocks(message.text)) {
      const trimmed = block.content.trim();
      if (trimmed.length === 0) continue;
      blockOrdinal += 1;
      const lineCount = trimmed.split(/\r?\n/).length;

      if (DIAGRAM_FENCE_LANGUAGES.has(block.language)) {
        const format =
          block.language === "mermaid" || block.language === "mmd"
            ? "mermaid"
            : block.language === "svg"
              ? "svg"
              : "ascii";
        const heading = firstMeaningfulLine(trimmed);
        artifacts.push({
          id: `diagram:block:${message.id}:${blockOrdinal}`,
          kind: "diagram",
          format,
          language: block.language || format,
          title: heading || block.language.toUpperCase() || format.toUpperCase(),
          subtitle: block.language.toUpperCase() || format.toUpperCase(),
          content: trimmed,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
        continue;
      }

      if (
        (block.language === "" || block.language === "text" || block.language === "txt") &&
        looksLikeAsciiDiagram(trimmed)
      ) {
        artifacts.push({
          id: `diagram:ascii:${message.id}:${blockOrdinal}`,
          kind: "diagram",
          format: "ascii",
          language: "ascii",
          title: firstMeaningfulLine(trimmed) || "ASCII",
          subtitle: "ASCII",
          content: trimmed,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
        continue;
      }

      if (MARKDOWN_FENCE_LANGUAGES.has(block.language)) {
        artifacts.push({
          id: `markdown:block:${message.id}:${blockOrdinal}`,
          kind: "markdown",
          sourceType: "block",
          title: firstMeaningfulLine(trimmed) || "Markdown",
          content: trimmed,
          lineCount,
          preview: makeSnippet(trimmed),
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
        continue;
      }

      const lang = block.language || "text";
      const firstLine = firstMeaningfulLine(trimmed);
      artifacts.push({
        id: `code:block:${message.id}:${blockOrdinal}`,
        kind: "code",
        sourceType: "block",
        language: lang,
        title: firstLine || lang,
        subtitle: lang,
        code: trimmed,
        lineCount,
        preview: makeSnippet(trimmed),
        messageId: message.id,
        role: message.role,
        createdAt: message.createdAt,
      });
    }

    // 4. Linked workspace / local files (images, markdown docs, mermaid files, code files)
    const stripped = stripFencedCodeBlocks(message.text);
    for (const href of extractMarkdownLinkHrefs(stripped)) {
      const parsed = parseMarkdownFileLink(href);
      if (!parsed) {
        // Also pick up direct remote image links (`[shot.png](https://...)`).
        if (
          /^https?:\/\//i.test(href) &&
          mediaMimeTypeFromExtension(extensionOf(href))?.startsWith("image/")
        ) {
          pushImageFromHref(href, {
            messageId: message.id,
            role: message.role,
            createdAt: message.createdAt,
            imageEmbed: false,
          });
        }
        continue;
      }
      const filePath = parsed.path;
      const ext = extensionOf(filePath);
      const mediaMime = mediaMimeTypeFromExtension(ext);
      if (mediaMime?.startsWith("image/")) {
        pushImageFromHref(href, {
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
          imageEmbed: false,
        });
        continue;
      }

      const normalizedKey = filePath.toLowerCase();
      if (seenFiles.has(normalizedKey)) continue;
      seenFiles.add(normalizedKey);

      const baseName = fileBasename(filePath) || filePath;
      if (MARKDOWN_EXTENSIONS.has(ext)) {
        artifacts.push({
          id: `markdown:file:${filePath}`,
          kind: "markdown",
          sourceType: "file",
          title: baseName,
          subtitle: filePath,
          path: filePath,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      } else if (DIAGRAM_EXTENSIONS.has(ext)) {
        artifacts.push({
          id: `diagram:file:${filePath}`,
          kind: "diagram",
          format: "file",
          language: "mermaid",
          title: baseName,
          subtitle: filePath,
          path: filePath,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      } else if (ext.length > 0 && !BINARY_NON_CODE_EXTENSIONS.has(ext) && mediaMime === null) {
        artifacts.push({
          id: `code:file:${filePath}`,
          kind: "code",
          sourceType: "file",
          language: languageFromExtension(ext),
          title: baseName,
          subtitle: filePath,
          path: filePath,
          messageId: message.id,
          role: message.role,
          createdAt: message.createdAt,
        });
      }
    }
  }

  // 5. Work-log viewed & output images
  for (const work of input.workImages ?? []) {
    if (work.viewedImagePath) {
      pushImageFromHref(work.viewedImagePath, {
        messageId: work.messageId,
        role: "assistant",
        createdAt: work.createdAt,
        imageEmbed: true,
      });
    }
    for (const resource of work.outputImages ?? []) {
      pushImage({
        kind: "image",
        title: `#${resource.index + 1}.png`,
        mimeType: "image/png",
        source: {
          _tag: "tool-output-image",
          environmentId: input.environmentId,
          resource,
        },
        messageId: work.messageId,
        role: "assistant",
        createdAt: work.createdAt,
      });
    }
  }

  // 6. Plans (markdown artifacts)
  for (const plan of input.plans ?? []) {
    const trimmed = plan.markdown.trim();
    if (trimmed.length === 0 || seenPlans.has(plan.id)) continue;
    seenPlans.add(plan.id);
    const lineCount = trimmed.split(/\r?\n/).length;
    artifacts.push({
      id: `markdown:plan:${plan.id}`,
      kind: "markdown",
      sourceType: "plan",
      title: plan.title?.trim() || firstMeaningfulLine(trimmed),
      content: trimmed,
      lineCount,
      preview: makeSnippet(trimmed),
      messageId: plan.messageId,
      role: "assistant",
      createdAt: plan.createdAt,
    });
  }

  return artifacts;
}

export function countThreadArtifactsByKind(
  artifacts: ReadonlyArray<ThreadArtifact>,
): Record<ThreadArtifactFilter, number> {
  const counts: Record<ThreadArtifactFilter, number> = {
    all: artifacts.length,
    image: 0,
    code: 0,
    diagram: 0,
    markdown: 0,
  };
  for (const artifact of artifacts) {
    counts[artifact.kind] += 1;
  }
  return counts;
}

export function filterThreadArtifacts(
  artifacts: ReadonlyArray<ThreadArtifact>,
  options: {
    readonly filter: ThreadArtifactFilter;
    readonly query?: string | undefined;
  },
): ReadonlyArray<ThreadArtifact> {
  const normalizedQuery = (options.query ?? "").trim().toLowerCase();
  return artifacts.filter((artifact) => {
    if (options.filter !== "all" && artifact.kind !== options.filter) return false;
    if (normalizedQuery.length === 0) return true;
    const haystack = [
      artifact.title,
      artifact.subtitle,
      artifact.kind,
      artifact.kind === "code" ? artifact.language : undefined,
      artifact.kind === "code" ? artifact.path : undefined,
      artifact.kind === "code" ? artifact.preview : undefined,
      artifact.kind === "diagram" ? artifact.format : undefined,
      artifact.kind === "diagram" ? artifact.path : undefined,
      artifact.kind === "diagram" ? artifact.content?.slice(0, 240) : undefined,
      artifact.kind === "markdown" ? artifact.path : undefined,
      artifact.kind === "markdown" ? artifact.preview : undefined,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export type InlinePreviewLinkKind = "image" | "pdf" | "markdown";

export interface InlinePreviewLinkBase {
  readonly id: string;
  readonly kind: InlinePreviewLinkKind;
  readonly href: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
}

export interface InlineImagePreviewLink extends InlinePreviewLinkBase {
  readonly kind: "image";
  readonly mimeType: string;
  readonly path?: string | undefined;
  readonly source: Extract<ThreadArtifactImageSource, { readonly _tag: "media-file" | "direct" }>;
}

export interface InlinePdfPreviewLink extends InlinePreviewLinkBase {
  readonly kind: "pdf";
  readonly path?: string | undefined;
  readonly resource?:
    | Extract<AssetResource, { readonly _tag: "media-file" | "draft-workspace-file" }>
    | undefined;
  readonly directUrl?: string | undefined;
}

export interface InlineMarkdownPreviewLink extends InlinePreviewLinkBase {
  readonly kind: "markdown";
  readonly path: string;
}

export type InlinePreviewLink =
  | InlineImagePreviewLink
  | InlinePdfPreviewLink
  | InlineMarkdownPreviewLink;

const DEFAULT_MAX_INLINE_PREVIEW_LINKS = 6;

function normalizeInlinePreviewKey(href: string): string {
  const parsed = parseMarkdownFileLink(href);
  if (parsed) return `file:${parsed.path.toLowerCase()}`;
  return `url:${href.trim().split("#")[0]!.toLowerCase()}`;
}

/**
 * Extracts non-embedded rich preview links from a single message's markdown:
 * linked images/GIFs (`[shot.gif](...)`), PDFs (`[spec.pdf](...)`), and local/workspace
 * Markdown documents (`[notes.md](...)`), skipping fenced code blocks and images already
 * embedded via `![alt](href)` or `<img src="...">`.
 */
export function extractInlinePreviewLinks(
  markdown: string,
  context: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | undefined;
    readonly workspaceRoot?: string | null | undefined;
    readonly maxItems?: number | undefined;
  },
): ReadonlyArray<InlinePreviewLink> {
  if (!markdown || (!markdown.includes("](") && !markdown.includes("file://"))) {
    return [];
  }
  const maxItems = context.maxItems ?? DEFAULT_MAX_INLINE_PREVIEW_LINKS;
  if (maxItems <= 0) return [];

  const seen = new Set<string>();
  for (const embed of extractMarkdownImageEmbeds(markdown)) {
    seen.add(normalizeInlinePreviewKey(embed.href));
  }

  const stripped = stripFencedCodeBlocks(markdown);
  const results: InlinePreviewLink[] = [];

  for (const href of extractMarkdownLinkHrefs(stripped)) {
    if (results.length >= maxItems) break;
    const key = normalizeInlinePreviewKey(href);
    if (seen.has(key)) continue;

    const parsed = parseMarkdownFileLink(href);
    if (parsed) {
      const filePath = parsed.path;
      const ext = extensionOf(filePath);
      const baseName = fileBasename(filePath) || filePath;
      const mediaMime = mediaMimeTypeFromExtension(ext);

      if (mediaMime?.startsWith("image/")) {
        const resolved = resolveMediaSource(href, {
          threadId: context.threadId,
          workspaceRoot: context.workspaceRoot ?? null,
          imageEmbed: false,
        });
        if (!resolved || resolved.access === "unavailable") continue;
        seen.add(key);
        if (resolved.access === "direct") {
          results.push({
            id: `inline:image:${key}`,
            kind: "image",
            href,
            title: baseName,
            subtitle: filePath,
            mimeType: mediaMime,
            path: filePath,
            source: {
              _tag: "direct",
              uri: resolved.uri,
              srcFragment: resolved.srcFragment,
            },
          });
        } else {
          results.push({
            id: `inline:image:${key}`,
            kind: "image",
            href,
            title: baseName,
            subtitle: filePath,
            mimeType: mediaMime,
            path: filePath,
            source: {
              _tag: "media-file",
              environmentId: context.environmentId,
              resource: resolved.resource,
              srcFragment: resolved.srcFragment,
              path: filePath,
            },
          });
        }
        continue;
      }

      if (ext === ".pdf") {
        const classified = classifyMarkdownImageSource(href, context.workspaceRoot ?? null);
        if (classified._tag === "Blocked") continue;
        if (classified._tag === "Direct") {
          seen.add(key);
          results.push({
            id: `inline:pdf:${key}`,
            kind: "pdf",
            href,
            title: baseName,
            subtitle: filePath,
            path: filePath,
            directUrl: classified.uri,
          });
          continue;
        }
        const pdfPath = classified.path;
        const resource = context.threadId
          ? ({
              _tag: "media-file",
              threadId: context.threadId,
              path: pdfPath,
              ...(classified.relative ? { hostOnly: true as const } : {}),
            } as const)
          : context.workspaceRoot
            ? ({
                _tag: "draft-workspace-file",
                cwd: context.workspaceRoot,
                path: pdfPath,
              } as const)
            : null;
        if (!resource) continue;
        seen.add(key);
        results.push({
          id: `inline:pdf:${key}`,
          kind: "pdf",
          href,
          title: baseName,
          subtitle: filePath,
          path: pdfPath,
          resource,
        });
        continue;
      }

      if (MARKDOWN_EXTENSIONS.has(ext)) {
        seen.add(key);
        results.push({
          id: `inline:markdown:${key}`,
          kind: "markdown",
          href,
          title: baseName,
          subtitle: filePath,
          path: filePath,
        });
      }
      continue;
    }

    if (/^https?:\/\//i.test(href)) {
      const ext = extensionOf(href);
      const baseName = fileBasename(href.split(/[?#]/)[0] ?? href) || href;
      const mediaMime = mediaMimeTypeFromExtension(ext);
      if (mediaMime?.startsWith("image/")) {
        seen.add(key);
        results.push({
          id: `inline:image:${key}`,
          kind: "image",
          href,
          title: baseName,
          mimeType: mediaMime,
          source: {
            _tag: "direct",
            uri: href,
            srcFragment: "",
          },
        });
        continue;
      }
      if (ext === ".pdf") {
        seen.add(key);
        results.push({
          id: `inline:pdf:${key}`,
          kind: "pdf",
          href,
          title: baseName,
          directUrl: href,
        });
      }
    }
  }

  return results;
}

export interface MarkdownThumbnailPreview {
  readonly heading: string | null;
  readonly excerpt: string;
  readonly empty: boolean;
}

function stripInlineMarkdownSyntax(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?)]|$)/g, "$1$2")
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?)]|$)/g, "$1$2")
    .replace(/^\s*>\s?/, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isMarkdownDividerOrTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  if (/^[-*_]{3,}$/.test(trimmed)) return true;
  if (/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(trimmed)) return true;
  return false;
}

function normalizeTableRow(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return trimmed;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
    .filter((cell) => cell.length > 0);
  return cells.join(" · ");
}

/**
 * Extracts a compact plain-text paper thumbnail preview (heading + ~220 char excerpt)
 * from raw Markdown, stripping frontmatter and syntax markers so timeline cards stay
 * fixed-height and never mount Shiki or nested Markdown renderers.
 */
export function extractMarkdownThumbnailPreview(
  rawMarkdown: string,
  maxExcerptChars = 220,
): MarkdownThumbnailPreview {
  const unmasked = maskMarkdownFrontmatter(rawMarkdown).trim();
  if (unmasked.length === 0) {
    return { heading: null, excerpt: "", empty: true };
  }

  let heading: string | null = null;
  const excerptLines: string[] = [];
  let inFence = false;

  for (const rawLine of unmasked.split(/\r?\n/)) {
    if (/^\s*(?:`{3,}|~{3,})/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (isMarkdownDividerOrTableSeparator(rawLine)) continue;

    if (!inFence) {
      const headingMatch = /^\s*#{1,6}\s+(.+?)\s*#*$/.exec(rawLine);
      if (headingMatch) {
        const cleanedHeading = stripInlineMarkdownSyntax(headingMatch[1] ?? "");
        if (cleanedHeading.length > 0) {
          if (heading === null && excerptLines.length === 0) {
            heading = cleanedHeading;
          } else {
            excerptLines.push(cleanedHeading);
          }
        }
        continue;
      }
    }

    const cleaned = stripInlineMarkdownSyntax(inFence ? rawLine : normalizeTableRow(rawLine));
    if (cleaned.length > 0) {
      excerptLines.push(cleaned);
    }
    if (excerptLines.length >= 6) break;
  }

  if (heading === null && excerptLines.length === 0) {
    return { heading: null, excerpt: "", empty: true };
  }

  const joined = excerptLines.join("\n").trim();
  const excerpt =
    joined.length > maxExcerptChars ? `${joined.slice(0, maxExcerptChars - 1).trimEnd()}…` : joined;

  return {
    heading:
      heading !== null && heading.length > 64 ? `${heading.slice(0, 63).trimEnd()}…` : heading,
    excerpt,
    empty: false,
  };
}

export interface InlinePreviewDisplayLabel {
  readonly stem: string;
  readonly ext: string;
  readonly fullName: string;
  readonly context: string;
  readonly fullPath: string;
}

function splitFilenameParts(name: string): { readonly stem: string; readonly ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1 || name.length - dot > 10) {
    return { stem: name, ext: "" };
  }
  return {
    stem: name.slice(0, dot),
    ext: name.slice(dot),
  };
}

function fallbackKindLabel(link: InlinePreviewLink, resolve: M): string {
  switch (link.kind) {
    case "markdown":
      return resolve(msg({ context: "file kind fallback label" })`Markdown`);
    case "pdf":
      return resolve(msg({ context: "file kind fallback label" })`PDF`);
    case "image":
      return link.mimeType === "image/gif"
        ? resolve(msg({ context: "file kind fallback label" })`GIF`)
        : resolve(msg({ context: "file kind fallback label" })`Image`);
  }
}

function parentPathSegmentsForLink(
  link: InlinePreviewLink,
  workspaceRoot: string | null | undefined,
): {
  readonly segments: ReadonlyArray<string>;
  readonly fullPath: string;
  readonly host: string | null;
} {
  const rawPath =
    link.subtitle ??
    (link.kind === "markdown" ? link.path : link.kind === "pdf" ? link.path : link.path);
  if (rawPath && rawPath.trim().length > 0) {
    const normalizedPath = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
    const normalizedRoot = workspaceRoot?.replace(/\\/g, "/").replace(/\/+$/, "") ?? "";
    const relative =
      normalizedRoot.length > 0 && normalizedPath.startsWith(`${normalizedRoot}/`)
        ? normalizedPath.slice(normalizedRoot.length + 1)
        : normalizedPath.replace(/^\/+/, "");
    const parts = relative.split("/").filter((part) => part.length > 0);
    return {
      segments: parts.slice(0, -1),
      fullPath: relative || normalizedPath,
      host: null,
    };
  }
  if (/^https?:\/\//i.test(link.href)) {
    try {
      const url = new URL(link.href);
      return { segments: [], fullPath: link.href, host: url.hostname };
    } catch {
      return { segments: [], fullPath: link.href, host: null };
    }
  }
  return { segments: [], fullPath: link.title, host: null };
}

function formatParentContext(segments: ReadonlyArray<string>, depth: number): string {
  if (segments.length === 0) return "";
  if (segments.length <= depth) {
    return segments.join("/");
  }
  return `…/${segments.slice(-depth).join("/")}`;
}

/**
 * Produces caption line 1 (stem + pinned extension) and disambiguated line 2 parent-path
 * context for every tile in an inline preview rail (so duplicate `README.md` tiles always
 * display their distinct directory paths).
 */
export function disambiguateInlinePreviewLabels(
  links: ReadonlyArray<InlinePreviewLink>,
  workspaceRoot?: string | null,
  resolve: M = mSource,
): ReadonlyArray<InlinePreviewDisplayLabel> {
  const entries = links.map((link) => {
    const { stem, ext } = splitFilenameParts(link.title);
    const meta = parentPathSegmentsForLink(link, workspaceRoot);
    return {
      link,
      stem,
      ext,
      fullName: link.title,
      segments: meta.segments,
      fullPath: meta.fullPath,
      host: meta.host,
      depth: Math.min(2, meta.segments.length),
    };
  });

  const contextFor = (entry: (typeof entries)[number]): string => {
    if (entry.segments.length > 0) {
      return formatParentContext(entry.segments, entry.depth);
    }
    if (entry.host) return entry.host;
    return fallbackKindLabel(entry.link, resolve);
  };

  // Expand parent directory depth for any colliding (fullName, context) pair until unique.
  for (let pass = 0; pass < 8; pass += 1) {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const key = `${entry.fullName.toLowerCase()}\0${contextFor(entry).toLowerCase()}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let widened = false;
    for (const entry of entries) {
      const key = `${entry.fullName.toLowerCase()}\0${contextFor(entry).toLowerCase()}`;
      if ((counts.get(key) ?? 0) > 1 && entry.depth < entry.segments.length) {
        entry.depth += 1;
        widened = true;
      }
    }
    if (!widened) break;
  }

  return entries.map((entry) => ({
    stem: entry.stem,
    ext: entry.ext,
    fullName: entry.fullName,
    context: contextFor(entry),
    fullPath: entry.fullPath,
  }));
}
