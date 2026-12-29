import type { ProjectEntry } from "@t3tools/contracts/project";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/filePreview";
import {
  fileBasename,
  isHostPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForComparison,
} from "@t3tools/shared/path";
import { projectEntryPath, projectPanelPath } from "./projectEntryPath.ts";

const fileTreeNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Natural case-insensitive file/folder ordering shared across all file trees and sibling pagers. */
export function compareFileTreeNames(left: string, right: string): number {
  return fileTreeNameCollator.compare(left, right);
}

export interface SiblingDirectoryQuery {
  readonly cwd: string;
  readonly directoryPath: string;
  readonly isHostPath: boolean;
  readonly parentDir: string;
}

export interface SiblingFileItem {
  /** Path formatted for opening/navigation (host path or `projectPanelPath` workspace path). */
  readonly path: string;
  /** Display file name (`basename`). */
  readonly name: string;
}

export interface SiblingFilesResult {
  readonly items: ReadonlyArray<SiblingFileItem>;
  readonly index: number;
  /** True when `currentPath` matched a real `kind: "file"` entry in the supplied directory listing. */
  readonly matchedInEntries: boolean;
}

export interface DeriveSiblingImagesOptions {
  /** Include `.svg` files when the surface renders them inside the same image pager (default: false). */
  readonly includeSvg?: boolean;
  /** Parent host directory used to list entries when `currentPath` is a host path. */
  readonly hostDirectory?: string | null;
}

export function isSvgImagePath(path: string): boolean {
  return /\.svg$/i.test(path);
}

export function isSiblingImagePath(path: string, includeSvg = false): boolean {
  return isWorkspaceImagePreviewPath(path) && (includeSvg || !isSvgImagePath(path));
}

function normalizeWorkspaceRelativeEntryPath(filePath: string): string {
  const entry = projectEntryPath(filePath);
  return entry.startsWith("./") && !entry.startsWith("./~/")
    ? entry.replace(/^(?:\.\/)+/, "")
    : entry;
}

function joinHostChildPath(parentDir: string, childName: string): string {
  const separator = isWindowsAbsolutePath(parentDir) ? "\\" : "/";
  const root = separator === "/" ? parentDir : parentDir.replaceAll("/", separator);
  const base = root.endsWith(separator) ? root : `${root}${separator}`;
  return base + childName;
}

/**
 * Computes the `projects.listEntries` arguments for the folder containing `filePath`.
 * Supports both workspace-relative paths (including `./~/...`) and host-absolute / `~/` paths.
 */
export function siblingDirectoryQuery(
  cwd: string | null | undefined,
  filePath: string | null | undefined,
): SiblingDirectoryQuery | null {
  if (!filePath || filePath.trim().length === 0) return null;

  if (isHostPath(filePath)) {
    if (isWindowsAbsolutePath(filePath)) {
      const trimmed = filePath.replace(/[\\/]+$/, "");
      const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
      if (sepIndex < 0) return null;
      const isDriveRoot = /^[A-Za-z]:[\\/]/.test(trimmed) && sepIndex === 2;
      const parentDir = isDriveRoot ? trimmed.slice(0, 3) : trimmed.slice(0, sepIndex);
      // Bare UNC server (`\\host`) is not a listable folder; its shares (`\\host\share`) are.
      if (parentDir.length === 0 || /^\\\\[^\\/]+$/.test(parentDir)) return null;
      return { cwd: parentDir, directoryPath: "", isHostPath: true, parentDir };
    }

    if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
      const normalized = filePath.startsWith("~\\") ? `~/${filePath.slice(2)}` : filePath;
      const trimmed = normalized.replace(/\/+$/, "");
      const sepIndex = trimmed.lastIndexOf("/");
      if (sepIndex <= 0) return null;
      const parentDir = sepIndex === 1 ? "~/" : trimmed.slice(0, sepIndex);
      return { cwd: parentDir, directoryPath: "", isHostPath: true, parentDir };
    }

    const trimmed = filePath.replace(/\/+$/, "");
    const sepIndex = trimmed.lastIndexOf("/");
    if (sepIndex < 0) return null;
    const parentDir = sepIndex === 0 ? "/" : trimmed.slice(0, sepIndex);
    return { cwd: parentDir, directoryPath: "", isHostPath: true, parentDir };
  }

  if (!cwd || cwd.trim().length === 0) return null;
  const entryPath = normalizeWorkspaceRelativeEntryPath(filePath).replace(/\/+$/, "");
  if (entryPath.length === 0) return null;
  const sepIndex = entryPath.lastIndexOf("/");
  const directoryPath = sepIndex < 0 ? "" : entryPath.slice(0, sepIndex);
  return { cwd, directoryPath, isHostPath: false, parentDir: directoryPath };
}

function comparableSiblingPath(path: string, isHost: boolean): string {
  if (isHost) return normalizeProjectPathForComparison(path);
  return normalizeWorkspaceRelativeEntryPath(path);
}

/**
 * Filters directory entries to sibling image files in the same folder as `currentPath`,
 * sorts them in natural case-insensitive order matching the file tree, and always guarantees
 * `currentPath` is present so indices remain stable even while listings load or truncate.
 */
export function deriveSiblingImages(
  entries: ReadonlyArray<ProjectEntry>,
  currentPath: string,
  options?: DeriveSiblingImagesOptions,
): SiblingFilesResult {
  const includeSvg = options?.includeSvg ?? false;
  const hostDirectory = options?.hostDirectory ?? null;
  const isHost = hostDirectory !== null && hostDirectory.length > 0;
  const currentKey = comparableSiblingPath(currentPath, isHost);

  const itemsByKey = new Map<string, SiblingFileItem>();

  if (isHost) {
    for (const entry of entries) {
      if (entry.kind !== "file") continue;
      if (entry.path.includes("/") || entry.path.includes("\\")) continue;
      if (!isSiblingImagePath(entry.path, includeSvg)) continue;
      const fullPath = joinHostChildPath(hostDirectory, entry.path);
      const key = comparableSiblingPath(fullPath, true);
      if (itemsByKey.has(key)) continue;
      itemsByKey.set(key, {
        path: key === currentKey ? currentPath : fullPath,
        name: fileBasename(fullPath),
      });
    }
  } else {
    const normalizedCurrent = normalizeWorkspaceRelativeEntryPath(currentPath).replace(/\/+$/, "");
    const lastSlash = normalizedCurrent.lastIndexOf("/");
    const parentDir = lastSlash < 0 ? "" : normalizedCurrent.slice(0, lastSlash);
    const prefix = parentDir.length > 0 ? `${parentDir}/` : "";

    for (const entry of entries) {
      if (entry.kind !== "file") continue;
      if (!entry.path.startsWith(prefix)) continue;
      const childName = entry.path.slice(prefix.length);
      if (childName.length === 0 || childName.includes("/")) continue;
      if (!isSiblingImagePath(entry.path, includeSvg)) continue;
      const panelPath = projectPanelPath(entry.path);
      const key = comparableSiblingPath(panelPath, false);
      if (itemsByKey.has(key)) continue;
      itemsByKey.set(key, {
        path: key === currentKey ? currentPath : panelPath,
        name: childName,
      });
    }
  }

  const matchedInEntries = itemsByKey.has(currentKey);
  if (currentPath.trim().length > 0 && !matchedInEntries) {
    itemsByKey.set(currentKey, {
      path: currentPath,
      name: fileBasename(currentPath),
    });
  }

  const items = [...itemsByKey.values()].sort((left, right) => {
    const compared = compareFileTreeNames(left.name, right.name);
    if (compared !== 0) return compared;
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
  });

  const foundIndex = items.findIndex((item) => item.path === currentPath);
  return {
    items,
    index: foundIndex >= 0 ? foundIndex : 0,
    matchedInEntries,
  };
}

/** Bounded sliding window of indices `[max(0, index - radius), min(count - 1, index + radius)]`. */
export function windowedIndices(index: number, count: number, radius: number): number[] {
  if (count <= 0 || radius < 0 || !Number.isFinite(index) || !Number.isFinite(radius)) {
    return [];
  }
  const center = Math.max(0, Math.min(count - 1, Math.trunc(index)));
  const r = Math.trunc(radius);
  const start = Math.max(0, center - r);
  const end = Math.min(count - 1, center + r);
  const result: number[] = [];
  for (let i = start; i <= end; i += 1) {
    result.push(i);
  }
  return result;
}

export function isIndexWithinWindow(candidate: number, center: number, radius: number): boolean {
  return Math.abs(candidate - center) <= radius;
}

/** Clamped next/previous index for bounded non-wrapping sibling navigation. */
export function stepSiblingIndex(index: number, count: number, delta: -1 | 1): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index + delta));
}
