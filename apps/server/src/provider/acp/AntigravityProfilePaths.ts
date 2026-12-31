// oxlint-disable effecttsgo/node-builtin-import -- lstat proves no managed component is a link.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/**
 * Proves a native runtime entry is at its literal path below the canonical profile: every
 * component exists with the expected type and none is a link. A link could point at another
 * child's transcript or another session's database under the same profile.
 */
export async function antigravityManagedPath(
  profileRoot: string,
  segments: ReadonlyArray<string>,
  kind: "file" | "directory",
): Promise<{ readonly path: string; readonly info: NodeFS.Stats } | undefined> {
  let current = profileRoot;
  let info: NodeFS.Stats | undefined;
  for (const [index, segment] of segments.entries()) {
    current = NodePath.join(current, segment);
    info = await NodeFSP.lstat(current).catch(() => undefined);
    const expectFile = kind === "file" && index === segments.length - 1;
    if (
      info === undefined ||
      info.isSymbolicLink() ||
      (expectFile ? !info.isFile() : !info.isDirectory())
    ) {
      return undefined;
    }
  }
  if (info === undefined) return undefined;
  return (await NodeFSP.realpath(current).catch(() => undefined)) === current
    ? { path: current, info }
    : undefined;
}

export const antigravityProfileRoot = (profileDirectory: string) =>
  NodeFSP.realpath(profileDirectory).catch(() => undefined);

const MAX_BRAIN_MTIME_WALK_ENTRIES = 50_000;
const BRAIN_MTIME_YIELD_EVERY = 256;

/**
 * Computes the latest `mtimeMs` across `brain/<sessionId>` without following symlinks, inspecting
 * top-level artifacts and `.system_generated/` before descending into `scratch/`. Short-circuits
 * as soon as any entry reaches `shortCircuitAfterMs`, and fails closed (`failClosedMtimeMs`) if
 * the entry cap is exceeded without proving staleness.
 */
export async function readAntigravityBrainLatestMtimeMs(input: {
  readonly profileRoot: string;
  readonly sessionId: string;
  readonly shortCircuitAfterMs?: number;
  readonly failClosedMtimeMs?: number;
  readonly maxEntries?: number;
}): Promise<number | undefined> {
  const root = await antigravityManagedPath(
    input.profileRoot,
    ["antigravity-acp", "brain", input.sessionId],
    "directory",
  );
  if (root === undefined) return undefined;

  const maxEntries = input.maxEntries ?? MAX_BRAIN_MTIME_WALK_ENTRIES;
  let latest = root.info.mtimeMs;
  if (input.shortCircuitAfterMs !== undefined && latest >= input.shortCircuitAfterMs) {
    return latest;
  }

  let visited = 1;
  // BFS prioritizes shallow artifacts and `.system_generated/` ahead of deep `scratch/` trees.
  const queue: Array<string> = [root.path];
  while (queue.length > 0) {
    const directory = queue.shift()!;
    const dirents = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(
      () => undefined,
    );
    if (dirents === undefined) {
      return input.failClosedMtimeMs ?? latest;
    }
    // Defer `scratch` to the back of the queue at the root so small metadata subtrees finish first.
    const ordered =
      directory === root.path
        ? [
            ...dirents.filter((entry) => entry.name !== "scratch"),
            ...dirents.filter((entry) => entry.name === "scratch"),
          ]
        : dirents;
    for (const entry of ordered) {
      if (entry.isSymbolicLink()) continue;
      visited += 1;
      if (visited > maxEntries) {
        return input.failClosedMtimeMs ?? input.shortCircuitAfterMs ?? latest;
      }
      if (visited % BRAIN_MTIME_YIELD_EVERY === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const target = NodePath.join(directory, entry.name);
      const info = await NodeFSP.lstat(target).catch(() => undefined);
      if (info === undefined || info.isSymbolicLink()) continue;
      if (info.mtimeMs > latest) latest = info.mtimeMs;
      if (input.shortCircuitAfterMs !== undefined && latest >= input.shortCircuitAfterMs) {
        return latest;
      }
      if (info.isDirectory()) {
        queue.push(target);
      }
    }
  }
  return latest;
}
