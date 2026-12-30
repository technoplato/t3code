import * as Effect from "effect/Effect";

import * as PisspourCli from "./PisspourCli.ts";
import * as PisspourIssueTracker from "./PisspourIssueTracker.ts";

/**
 * The Pisspour Issues tracker over the local `issues` CLI. Needs `SourceControlHost` to run the
 * CLI and `FileSystem` / `Path` to resolve `~/.local/bin/issues` when absent from `PATH`.
 */
export const make = PisspourIssueTracker.make.pipe(
  Effect.provideServiceEffect(PisspourCli.PisspourCli, PisspourCli.make),
);
