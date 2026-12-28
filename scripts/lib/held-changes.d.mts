export interface HeldChange {
  readonly commit: string;
  readonly marker: string;
  readonly name: string;
  readonly until: string;
  readonly buildFrom: string;
}
export const heldChanges: ReadonlyArray<HeldChange>;
export function findHeldChanges(
  contains: (commit: string) => boolean,
  held?: ReadonlyArray<HeldChange>,
): Array<HeldChange>;
export function heldChangesMessage(found: ReadonlyArray<HeldChange>): string;
export function historyContains(
  git: (...args: Array<string>) => number | null,
  commit: string,
): boolean;
export function refuseHeldChanges(repoRoot: string): void;
export function findHeldChangesInApp(
  appPath: string,
  read?: (path: string) => { includes(text: string): boolean } | null,
  held?: ReadonlyArray<HeldChange>,
): Array<HeldChange>;
export function refuseHeldApp(appPath: string): void;
