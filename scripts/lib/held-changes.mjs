import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Changes on the main line that no device may get yet. A build that contains one is refused, whoever starts it.
 * `marker` is text that only an app built with the change holds: an app built earlier, or in another checkout, says
 * nothing reliable about its commit.
 * Take a line out once `until` has happened.
 */
export const heldChanges = [
  {
    commit: "a4425063b79",
    marker: "goldStandardEnabled",
    name: "Gold Standard Mode (#4313)",
    until: "both independent reviews of its off switch pass",
    buildFrom: "release/without-gold-standard",
  },
];

export function findHeldChanges(contains, held = heldChanges) {
  return held.filter((change) => contains(change.commit));
}

export function heldChangesMessage(found) {
  return found
    .map(
      (change) =>
        `This version contains ${change.name}, held back until ${change.until}. Put your change on ${change.buildFrom} and install from there.`,
    )
    .join("\n");
}

export function historyContains(git, commit) {
  // A commit this checkout never fetched cannot be in its history.
  if (git("cat-file", "-e", `${commit}^{commit}`) !== 0) return false;
  const status = git("merge-base", "--is-ancestor", commit, "HEAD");
  if (status !== 0 && status !== 1) throw new Error(`Could not tell whether HEAD holds ${commit}.`);
  return status === 0;
}

export function refuseHeldChanges(repoRoot) {
  const git = (...args) =>
    NodeChildProcess.spawnSync("git", args, { cwd: repoRoot, stdio: "ignore" }).status;
  const found = findHeldChanges((commit) => historyContains(git, commit));
  if (found.length > 0) throw new Error(heldChangesMessage(found));
}

const appCodePaths = ["Contents/Resources/app.asar", "main.jsbundle"];

const readIfPresent = (path) => (NodeFS.existsSync(path) ? NodeFS.readFileSync(path) : null);

export function findHeldChangesInApp(appPath, read = readIfPresent, held = heldChanges) {
  if (held.length === 0) return [];
  const code = appCodePaths
    .map((path) => read(NodePath.join(appPath, path)))
    .filter((content) => content !== null);
  if (code.length === 0) throw new Error(`Found no app code to check in ${appPath}.`);
  return held.filter((change) => code.some((content) => content.includes(change.marker)));
}

export function refuseHeldApp(appPath) {
  const found = findHeldChangesInApp(appPath);
  if (found.length > 0) throw new Error(`${heldChangesMessage(found)} (${appPath})`);
}
