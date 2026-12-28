export function findStalePatches(wantedLock: string, installedLock: string): Array<string>;
export function iosProjectPatchesAreStale(wantedLock: string, projectText: string): boolean;
export function bringPatchesInLine(folder: {
  readonly readWanted: () => string;
  readonly readInstalled: () => string;
  readonly install: (stale: ReadonlyArray<string>) => void;
}): Array<string>;
export function ensurePatchedPackages(repoRoot: string): Array<string>;
export function isIosProjectStale(repoRoot: string, iosRoot: string): boolean;
