import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** The patches a pnpm lock file names, as package@version with the hash of the patch. */
function readPatchHashes(lockText) {
  const section = /^patchedDependencies:\n((?:[ ]{2}.*\n?)*)/m.exec(lockText)?.[1] ?? "";
  return new Map(
    [...section.matchAll(/^ {2}'?([^'\n]+?)'?: ([0-9a-z]+)$/gm)].map(([, name, hash]) => [
      name,
      hash,
    ]),
  );
}

/** Patches that the lock file asks for and the folder does not hold in that version. */
export function findStalePatches(wantedLock, installedLock) {
  const installed = readPatchHashes(installedLock);
  return [...readPatchHashes(wantedLock)]
    .filter(([name, hash]) => installed.get(name) !== hash)
    .map(([name]) => name);
}

/** Whether a generated Xcode project compiles a patched package from another copy than the lock file's. */
export function iosProjectPatchesAreStale(wantedLock, projectText) {
  const wanted = readPatchHashes(wantedLock);
  return [...projectText.matchAll(/\.pnpm\/([^/"]+?)_patch_hash=([0-9a-z]+)/g)].some(
    ([, folder, hash]) => !wanted.get(folder.replace("+", "/"))?.startsWith(hash),
  );
}

/** Installs when a patch is out of date and returns which were; throws when that did not help. */
export function bringPatchesInLine({ readWanted, readInstalled, install }) {
  const stale = findStalePatches(readWanted(), readInstalled());
  if (stale.length === 0) return stale;
  install(stale);
  const left = findStalePatches(readWanted(), readInstalled());
  if (left.length > 0) {
    throw new Error(
      `node_modules still holds other patches than pnpm-lock.yaml asks for: ${left.join(", ")}. A build now would lose them.`,
    );
  }
  return stale;
}

const readIfThere = (path) => (NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "");

/**
 * Before a build: a checkout that got new commits but no new install still compiles the old
 * patches, and nothing in the app says so.
 */
export function ensurePatchedPackages(repoRoot) {
  return bringPatchesInLine({
    readWanted: () => NodeFS.readFileSync(NodePath.join(repoRoot, "pnpm-lock.yaml"), "utf8"),
    // pnpm's own record of what it put into node_modules.
    readInstalled: () => readIfThere(NodePath.join(repoRoot, "node_modules", ".pnpm", "lock.yaml")),
    install: (stale) => {
      console.log(
        `[install] Patches out of date in node_modules: ${stale.join(", ")}. Installing...`,
      );
      const result = NodeChildProcess.spawnSync("pnpm", ["install", "--frozen-lockfile"], {
        cwd: repoRoot,
        // Without a terminal pnpm would stop at a question.
        env: { ...process.env, CI: "true" },
        stdio: ["ignore", "inherit", "inherit"],
      });
      if (result.status !== 0) {
        throw new Error(
          `pnpm install failed (${result.error?.message ?? `exit ${result.status}`}).`,
        );
      }
    },
  });
}

/** Whether the generated Xcode project of the phone app must be made again. */
export function isIosProjectStale(repoRoot, iosRoot) {
  return iosProjectPatchesAreStale(
    NodeFS.readFileSync(NodePath.join(repoRoot, "pnpm-lock.yaml"), "utf8"),
    readIfThere(NodePath.join(iosRoot, "Pods", "Pods.xcodeproj", "project.pbxproj")),
  );
}
