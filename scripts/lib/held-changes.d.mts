export interface HeldChange {
  readonly commit: string;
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
