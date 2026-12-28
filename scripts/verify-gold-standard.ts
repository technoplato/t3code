#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  GOLD_STANDARD_SCAN_ENTRIES,
  GOLD_STANDARD_WIRE_MODE,
  type GoldStandardScanEntry,
} from "@t3tools/contracts/goldStandardStrings.on";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ProviderInteractionMode,
} from "@t3tools/contracts/providerPolicy";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export class GoldStandardProofError extends Schema.TaggedError<GoldStandardProofError>()(
  "GoldStandardProofError",
  {
    proof: Schema.Literals(["p1", "p2", "p3"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `[${this.proof}] ${this.detail}`;
  }
}

interface WorkspaceAppTarget {
  readonly dirName: string;
  readonly packageName: string;
  readonly appDir: string;
  readonly kind: "server" | "web" | "desktop" | "mobile" | "mobile-nitro" | "docs" | "marketing";
  readonly entryRelPath: string;
  readonly outputDir: string;
  readonly buildCommands: ReadonlyArray<{
    readonly cwd: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
  }>;
}

interface TextSourceTarget {
  readonly label: string;
  readonly filePath: string;
}

const PackageJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    main: Schema.optional(Schema.String),
    scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
);
const decodePackageJson = Schema.decodeEffect(PackageJsonSchema);
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeInteractionModeEffect = Schema.decodeUnknownEffect(ProviderInteractionMode);
const encodeInteractionModeEffect = Schema.encodeUnknownEffect(ProviderInteractionMode);

const formatJsonLiteral = (value: unknown) =>
  encodeJsonUnknown(value).pipe(Effect.orElseSucceed(() => String(value)));

const runProcess = Effect.fn("goldStandardProof.runProcess")(function* (input: {
  readonly cwd: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const started = yield* Clock.currentTimeMillis;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, input.args, {
          cwd: input.cwd,
          extendEnv: true,
          forceKillAfter: "5 seconds",
        }),
      );
      const [output, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
        { concurrency: 2 },
      );
      const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
      return { exitCode: Number(exitCode), output, seconds };
    }),
  );
});

/** Dynamically discovers every production app bundle under `apps/`. Fails closed on unknown apps. */
export const discoverWorkspaceApps = Effect.fn("goldStandardProof.discoverWorkspaceApps")(
  function* (repoRoot: string, tempRoot: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const appsRoot = path.join(repoRoot, "apps");
    const entries = (yield* fs.readDirectory(appsRoot)).toSorted();
    const targets: Array<WorkspaceAppTarget> = [];

    for (const dirName of entries) {
      const appDir = path.join(appsRoot, dirName);
      const stat = yield* fs.stat(appDir);
      if (stat.type !== "Directory") continue;

      const manifestPath = path.join(appDir, "package.json");
      if (!(yield* fs.exists(manifestPath))) {
        return yield* new GoldStandardProofError({
          proof: "p2",
          detail: `Workspace directory apps/${dirName} has no package.json.`,
        });
      }
      const manifest = yield* decodePackageJson(yield* fs.readFileString(manifestPath)).pipe(
        Effect.mapError(
          (cause) =>
            new GoldStandardProofError({
              proof: "p2",
              detail: `Could not decode apps/${dirName}/package.json: ${String(cause)}`,
            }),
        ),
      );
      const scripts = manifest.scripts ?? {};
      const hasMetro = yield* fs.exists(path.join(appDir, "metro.config.js"));
      const hasAppJson = yield* fs.exists(path.join(appDir, "app.json"));
      const hasBlume = yield* fs.exists(path.join(appDir, "blume.config.ts"));
      const hasAstro = yield* fs.exists(path.join(appDir, "astro.config.mjs"));
      const viteConfigPath = path.join(appDir, "vite.config.ts");
      const hasViteConfig = yield* fs.exists(viteConfigPath);
      const viteConfigText = hasViteConfig ? yield* fs.readFileString(viteConfigPath) : "";

      if (hasMetro) {
        const outDir = path.join(tempRoot, `bundle-${dirName}`);
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "mobile",
          entryRelPath: manifest.main ?? "index.ts",
          outputDir: outDir,
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: [
                "--filter",
                manifest.name,
                "exec",
                "expo",
                "export",
                "--platform",
                "ios",
                "--no-bytecode",
                "--output-dir",
                outDir,
              ],
            },
          ],
        });
      } else if (hasAppJson && typeof scripts["bundle:check"] === "string") {
        const outDir = path.join(tempRoot, `bundle-${dirName}`);
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "mobile-nitro",
          entryRelPath: "src/index.tsx",
          outputDir: outDir,
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "exec", "nitro-ui", "prepare"],
            },
            {
              cwd: appDir,
              command: "node",
              args: ["scripts/preview-stream.ts"],
            },
            {
              cwd: repoRoot,
              command: "pnpm",
              args: [
                "--filter",
                manifest.name,
                "exec",
                "nitro-ui",
                "bundle",
                "--platform",
                "ios",
                "--output",
                path.join(outDir, "bundle.js"),
                "--asset-catalog",
                path.join(outDir, "bundle.xcassets"),
              ],
            },
          ],
        });
      } else if (hasBlume) {
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "docs",
          entryRelPath: "Sidebar.astro",
          outputDir: path.join(appDir, "dist"),
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "run", "build"],
            },
          ],
        });
      } else if (hasAstro) {
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "marketing",
          entryRelPath: "src/lib/site.ts",
          outputDir: path.join(appDir, "dist"),
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", "@t3tools/docs", "run", "build"],
            },
            {
              cwd: appDir,
              command: "node",
              args: ["scripts/stage-install-scripts.mjs"],
            },
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "exec", "astro", "build"],
            },
            {
              cwd: appDir,
              command: "node",
              args: ["scripts/copy-docs.mjs"],
            },
          ],
        });
      } else if (typeof scripts["build:bundle"] === "string") {
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "server",
          entryRelPath: "src/server.ts",
          outputDir: path.join(appDir, "dist"),
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "run", "build:bundle"],
            },
          ],
        });
      } else if (hasViteConfig && /\bpack\s*:/.test(viteConfigText)) {
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "desktop",
          entryRelPath: "src/main.ts",
          outputDir: path.join(appDir, "dist-electron"),
          buildCommands: [
            {
              cwd: appDir,
              command: "node",
              args: ["scripts/build-preview-annotation-css.mjs"],
            },
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "exec", "vp", "pack"],
            },
          ],
        });
      } else if (typeof scripts.build === "string") {
        targets.push({
          dirName,
          packageName: manifest.name,
          appDir,
          kind: "web",
          entryRelPath: "src/main.tsx",
          outputDir: path.join(appDir, "dist"),
          buildCommands: [
            {
              cwd: repoRoot,
              command: "pnpm",
              args: ["--filter", manifest.name, "run", "build"],
            },
          ],
        });
      } else {
        return yield* new GoldStandardProofError({
          proof: "p2",
          detail: `Unrecognized workspace app bundler layout under apps/${dirName}.`,
        });
      }
    }

    return targets;
  },
);

const walkFilesRecursive = Effect.fn("goldStandardProof.walkFilesRecursive")(function* (
  rootDir: string,
  options?: { readonly skipDirs?: ReadonlySet<string> },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = yield* fs.exists(rootDir).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return [] as ReadonlyArray<string>;
  const results: Array<string> = [];
  const queue: Array<string> = [rootDir];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
    for (const name of names.toSorted()) {
      if (options?.skipDirs?.has(name)) continue;
      const full = path.join(dir, name);
      const stat = yield* fs.stat(full).pipe(Effect.option);
      if (Option.isNone(stat)) continue;
      if (stat.value.type === "Directory") {
        queue.push(full);
      } else if (stat.value.type === "File") {
        results.push(full);
      }
    }
  }
  return results as ReadonlyArray<string>;
});

/** Dynamically discovers every source file carried as text into a bundle (raw assets + vite define embeds). */
export const discoverTextSourceTargets = Effect.fn("goldStandardProof.discoverTextSourceTargets")(
  function* (repoRoot: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const seen = new Set<string>();
    const targets: Array<TextSourceTarget> = [];
    const addTarget = (filePath: string) => {
      const normalized = path.resolve(filePath);
      if (seen.has(normalized)) return;
      seen.add(normalized);
      targets.push({
        label: `text:${path.relative(repoRoot, normalized)}`,
        filePath: normalized,
      });
    };

    const skipDirs = new Set([
      "node_modules",
      "dist",
      "dist-electron",
      ".git",
      ".vite-plus",
      ".nitro",
      "ios",
      "android",
    ]);

    for (const rootName of ["apps", "packages"]) {
      const files = yield* walkFilesRecursive(path.join(repoRoot, rootName), { skipDirs });
      for (const file of files) {
        if (/\.raw\.(?:html|js|mjs|cjs)$/.test(file)) {
          addTarget(file);
        }
        if (file.endsWith("/vite.config.ts")) {
          const content = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
          const dir = path.dirname(file);
          for (const match of content.matchAll(
            /readFileSync\(\s*new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
          )) {
            const rel = match[1];
            if (!rel) continue;
            const resolved = path.resolve(dir, rel);
            if (yield* fs.exists(resolved)) {
              addTarget(resolved);
            }
          }
        }
      }
    }

    return targets;
  },
);

const buildTarget = Effect.fn("goldStandardProof.buildTarget")(function* (
  target: WorkspaceAppTarget,
) {
  const fs = yield* FileSystem.FileSystem;
  const started = yield* Clock.currentTimeMillis;
  if (target.kind === "mobile" || target.kind === "mobile-nitro") {
    yield* fs.remove(target.outputDir, { recursive: true, force: true }).pipe(Effect.ignore);
    yield* fs.makeDirectory(target.outputDir, { recursive: true });
  }
  let combinedOutput = "";
  for (const step of target.buildCommands) {
    const result = yield* runProcess(step);
    combinedOutput += `\n$ ${step.command} ${step.args.join(" ")}\n${result.output}`;
    if (result.exitCode !== 0) {
      const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
      return { exitCode: result.exitCode, output: combinedOutput, seconds };
    }
  }
  const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  return { exitCode: 0, output: combinedOutput, seconds };
});

function plantImportInSource(
  original: string,
  entryRelPath: string,
  importPath: string,
  symbolName: string,
): string {
  const normalizedSpecifier = importPath.startsWith(".") ? importPath : `./${importPath}`;
  const importLine = `import { ${symbolName} } from ${JSON.stringify(normalizedSpecifier)};\nReflect.set(globalThis, "__t3BoundaryProbe", ${symbolName});\n`;
  if (entryRelPath.endsWith(".astro")) {
    const start = original.indexOf("---\n");
    if (start >= 0) {
      const insertAt = start + 4;
      const bodyWithFrontmatter =
        original.slice(0, insertAt) + importLine + original.slice(insertAt);
      return bodyWithFrontmatter.replace(
        "<div data-t3-sidebar>",
        `<div data-t3-sidebar data-t3-boundary-probe={${symbolName}}>`,
      );
    }
    return `---\n${importLine}---\n${original}`;
  }
  return `${importLine}${original}`;
}

const selectApps = (
  allApps: ReadonlyArray<WorkspaceAppTarget>,
  appsFilter: Option.Option<string>,
): ReadonlyArray<WorkspaceAppTarget> => {
  if (Option.isNone(appsFilter)) return allApps;
  const wanted = new Set(
    appsFilter.value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );
  return allApps.filter((app) => wanted.has(app.dirName));
};

/** P1: Prove every workspace app bundler refuses importing an on-side or test-layer module. */
export const runProofP1 = Effect.fn("goldStandardProof.p1")(function* (input: {
  readonly repoRoot: string;
  readonly appsFilter: Option.Option<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gs-p1-" });
  const allApps = yield* discoverWorkspaceApps(input.repoRoot, tempRoot);
  const apps = selectApps(allApps, input.appsFilter);
  if (apps.length === 0) {
    return yield* new GoldStandardProofError({
      proof: "p1",
      detail: `No matching workspace app found for filter "${Option.getOrElse(input.appsFilter, () => "")}".`,
    });
  }

  const probes = [
    {
      label: "on_side",
      targetFile: path.join(input.repoRoot, "packages/contracts/src/goldStandardStrings.on.ts"),
      symbolName: "GOLD_STANDARD_WIRE_MODE",
    },
    {
      label: "test_layer",
      targetFile: path.join(input.repoRoot, "packages/contracts/testkit/shippingBoundaryProbe.ts"),
      symbolName: "TESTKIT_SHIPPING_PROBE",
    },
  ] as const;

  const failures: Array<string> = [];
  for (const app of apps) {
    const entryPath = path.join(app.appDir, app.entryRelPath);
    for (const probe of probes) {
      const relImport = path
        .relative(path.dirname(entryPath), probe.targetFile)
        .replaceAll("\\", "/");
      const result = yield* Effect.acquireUseRelease(
        Effect.gen(function* () {
          const original = yield* fs.readFileString(entryPath);
          const mutated = plantImportInSource(
            original,
            app.entryRelPath,
            relImport,
            probe.symbolName,
          );
          yield* fs.writeFileString(entryPath, mutated);
          return original;
        }),
        () => buildTarget(app),
        (original) => fs.writeFileString(entryPath, original).pipe(Effect.ignore),
      );
      const refused = result.exitCode !== 0;
      const status = refused ? "REFUSED" : "ACCEPTED (FAIL)";
      yield* Console.log(
        `[p1] app=${app.dirName} probe=${probe.label} exit=${result.exitCode} seconds=${result.seconds.toFixed(1)}s status=${status}`,
      );
      if (!refused) {
        failures.push(`apps/${app.dirName} accepted ${probe.label} import (${relImport})`);
      }
    }
  }

  if (failures.length > 0) {
    return yield* new GoldStandardProofError({
      proof: "p1",
      detail: `Production bundlers accepted forbidden imports:\n- ${failures.join("\n- ")}`,
    });
  }
  yield* Console.log(`[p1] PASS (${apps.length} apps x ${probes.length} probes refused)`);
}, Effect.scoped);

interface ScanHit {
  readonly file: string;
  readonly kind: GoldStandardScanEntry["kind"];
  readonly text: string;
  readonly encoding: "utf8" | "utf16le";
}

const scanFilesForModeStrings = Effect.fn("goldStandardProof.scanFiles")(function* (
  files: ReadonlyArray<string>,
  displayRoot: string,
  entries: ReadonlyArray<GoldStandardScanEntry>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const compiled = entries.map((entry) => ({
    entry,
    utf8: Buffer.from(entry.text, "utf8"),
    utf16le: Buffer.from(entry.text, "utf16le"),
  }));
  const hits: Array<ScanHit> = [];
  for (const file of files) {
    const raw = yield* fs.readFile(file);
    const buf = Buffer.from(raw);
    const rel = path.relative(displayRoot, file);
    for (const item of compiled) {
      if (buf.includes(item.utf8)) {
        hits.push({ file: rel, kind: item.entry.kind, text: item.entry.text, encoding: "utf8" });
      }
      if (buf.includes(item.utf16le)) {
        hits.push({ file: rel, kind: item.entry.kind, text: item.entry.text, encoding: "utf16le" });
      }
    }
  }
  return hits;
});

/** P2: Build every workspace app bundle (derived) and scan every emitted file + raw text sources. */
export const runProofP2 = Effect.fn("goldStandardProof.p2")(function* (input: {
  readonly repoRoot: string;
  readonly appsFilter: Option.Option<string>;
  readonly includeTextSources: boolean;
  readonly skipBuild: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gs-p2-" });
  const allApps = yield* discoverWorkspaceApps(input.repoRoot, tempRoot);
  const apps = selectApps(allApps, input.appsFilter);
  if (apps.length === 0) {
    return yield* new GoldStandardProofError({
      proof: "p2",
      detail: `No matching workspace app found for filter "${Option.getOrElse(input.appsFilter, () => "")}".`,
    });
  }

  const entries = GOLD_STANDARD_SCAN_ENTRIES;
  yield* Console.log(
    `[p2] Loaded ${entries.length} mode strings from packages/contracts/src/goldStandardStrings.on.ts`,
  );

  let totalHits = 0;
  const bundleSummaries: Array<string> = [];

  for (const app of apps) {
    let buildSeconds = 0;
    if (!input.skipBuild || app.kind === "mobile" || app.kind === "mobile-nitro") {
      const built = yield* buildTarget(app);
      buildSeconds = built.seconds;
      if (built.exitCode !== 0) {
        return yield* new GoldStandardProofError({
          proof: "p2",
          detail: `Build failed for apps/${app.dirName} (exit ${built.exitCode}):\n${built.output.slice(-2000)}`,
        });
      }
    }
    const files = yield* walkFilesRecursive(app.outputDir);
    if (files.length === 0) {
      return yield* new GoldStandardProofError({
        proof: "p2",
        detail: `Bundle apps/${app.dirName} produced 0 files in ${app.outputDir}.`,
      });
    }
    const hits = yield* scanFilesForModeStrings(files, app.outputDir, entries);
    totalHits += hits.length;
    const summary = `bundle=apps/${app.dirName} files=${files.length} build_s=${buildSeconds.toFixed(1)}s hits=${hits.length}`;
    bundleSummaries.push(summary);
    yield* Console.log(`[p2] ${summary}`);
    for (const hit of hits.slice(0, 15)) {
      const snippet = yield* formatJsonLiteral(hit.text.slice(0, 72));
      yield* Console.log(`  HIT [${hit.kind}/${hit.encoding}] ${hit.file}: ${snippet}`);
    }
    if (hits.length > 15) {
      yield* Console.log(`  ... and ${hits.length - 15} more hits in apps/${app.dirName}`);
    }
  }

  if (Option.isNone(input.appsFilter) || input.includeTextSources) {
    const textTargets = yield* discoverTextSourceTargets(input.repoRoot);
    for (const target of textTargets) {
      const hits = yield* scanFilesForModeStrings([target.filePath], input.repoRoot, entries);
      totalHits += hits.length;
      const summary = `bundle=${target.label} files=1 build_s=0.0s hits=${hits.length}`;
      bundleSummaries.push(summary);
      yield* Console.log(`[p2] ${summary}`);
      for (const hit of hits.slice(0, 15)) {
        const snippet = yield* formatJsonLiteral(hit.text.slice(0, 72));
        yield* Console.log(`  HIT [${hit.kind}/${hit.encoding}] ${hit.file}: ${snippet}`);
      }
    }
  }

  if (totalHits > 0) {
    return yield* new GoldStandardProofError({
      proof: "p2",
      detail: `Found ${totalHits} mode-string hit(s) across ${bundleSummaries.length} bundle(s).`,
    });
  }
  yield* Console.log(`[p2] PASS (0 hits across ${bundleSummaries.length} bundles)`);
}, Effect.scoped);

/** P3: Verify shipped off-side behavior directly (Part A bare Node codec + Part B unswapped Vitest off tests). */
export const runProofP3 = Effect.fn("goldStandardProof.p3")(function* (input: {
  readonly repoRoot: string;
}) {
  const started = yield* Clock.currentTimeMillis;

  // Part A: bare Node import of the shipping contracts codec (zero bundler, zero Vitest, zero swap).
  const failures: Array<string> = [];

  if (DEFAULT_PROVIDER_INTERACTION_MODE !== "default") {
    failures.push(`Expected default mode "default", got ${DEFAULT_PROVIDER_INTERACTION_MODE}`);
  }
  const defaultDecoded = yield* Effect.result(decodeInteractionModeEffect("default"));
  if (!Result.isSuccess(defaultDecoded) || defaultDecoded.success !== "default") {
    failures.push('decode("default") did not return "default"');
  }
  const planDecoded = yield* Effect.result(decodeInteractionModeEffect("plan"));
  if (!Result.isSuccess(planDecoded) || planDecoded.success !== "plan") {
    failures.push('decode("plan") did not return "plan"');
  }
  for (const unoffered of [GOLD_STANDARD_WIRE_MODE, "future-mode-v99", ""]) {
    const renderedInput = yield* formatJsonLiteral(unoffered);
    const outcome = yield* Effect.result(decodeInteractionModeEffect(unoffered));
    if (Result.isSuccess(outcome)) {
      if (outcome.success !== "default") {
        const renderedOut = yield* formatJsonLiteral(outcome.success);
        failures.push(`decode(${renderedInput}) returned ${renderedOut} instead of "default"`);
      }
    } else {
      failures.push(
        `decode(${renderedInput}) threw instead of defaulting: ${String(outcome.failure)}`,
      );
    }
  }
  const encodeOutcome = yield* Effect.result(encodeInteractionModeEffect(GOLD_STANDARD_WIRE_MODE));
  if (Result.isSuccess(encodeOutcome)) {
    const renderedInput = yield* formatJsonLiteral(GOLD_STANDARD_WIRE_MODE);
    failures.push(`encode(${renderedInput}) succeeded on off side`);
  }
  const nonStringOutcome = yield* Effect.result(decodeInteractionModeEffect(123));
  if (Result.isSuccess(nonStringOutcome)) {
    failures.push("decode(123) succeeded instead of failing");
  } else {
    const nonStringMessage = nonStringOutcome.failure.message;
    if (nonStringMessage.includes(GOLD_STANDARD_WIRE_MODE)) {
      failures.push(`decode(123) error mentioned unoffered mode: ${nonStringMessage}`);
    }
    if (!nonStringMessage.includes("default") || !nonStringMessage.includes("plan")) {
      failures.push(`decode(123) error did not list offered modes: ${nonStringMessage}`);
    }
  }
  const jsonDoc = yield* formatJsonLiteral(Schema.toJsonSchemaDocument(ProviderInteractionMode));
  if (jsonDoc.includes(GOLD_STANDARD_WIRE_MODE)) {
    failures.push(`ProviderInteractionMode JSON Schema exposed unoffered mode: ${jsonDoc}`);
  }

  const partASeconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  yield* Console.log(
    `[p3] part=node-direct-off-codec seconds=${partASeconds.toFixed(2)}s failures=${failures.length}`,
  );
  for (const failure of failures) {
    yield* Console.log(`  FAIL: ${failure}`);
  }

  // Part B: run off-side behavior suites under the default Vitest projects (zero swap plugin).
  const p3Tests = [
    "apps/server/src/goldStandard/GoldStandardOffBehavior.p3.test.ts",
    "packages/client-runtime/src/interactionModeOff.p3.test.ts",
    "packages/provider-pi/src/server/interactionModeOff.p3.test.ts",
  ];
  const partB = yield* runProcess({
    cwd: input.repoRoot,
    command: "vp",
    args: ["test", "run", ...p3Tests],
  });
  yield* Console.log(
    `[p3] part=vitest-off-suites exit=${partB.exitCode} seconds=${partB.seconds.toFixed(1)}s`,
  );
  if (partB.exitCode !== 0) {
    yield* Console.log(partB.output);
    failures.push(`Off-side Vitest P3 suites exited ${partB.exitCode}`);
  }

  if (failures.length > 0) {
    return yield* new GoldStandardProofError({
      proof: "p3",
      detail: `P3 failed with ${failures.length} failure(s):\n- ${failures.join("\n- ")}`,
    });
  }
  const totalSeconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  yield* Console.log(`[p3] PASS total_seconds=${totalSeconds.toFixed(1)}s`);
});

const repoRootFromModule = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL("..", import.meta.url));
});

const handleProof = <E, R>(effect: Effect.Effect<void, E, R>) =>
  effect.pipe(
    Effect.catch((error) =>
      Console.error(error instanceof Error ? error.message : String(error)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        ),
      ),
    ),
  );

const appsFlag = Flag.String("apps").pipe(
  Flag.withDescription(
    "Optional comma-separated workspace app directory names under apps/ to run as a slice.",
  ),
  Flag.optional,
);

const p1Command = Command.make("p1", { apps: appsFlag }, ({ apps }) =>
  handleProof(
    Effect.gen(function* () {
      const repoRoot = yield* repoRootFromModule;
      yield* runProofP1({ repoRoot, appsFilter: apps });
    }),
  ),
);

const p2Command = Command.make(
  "p2",
  {
    apps: appsFlag,
    includeTextSources: Flag.Boolean("include-text-sources").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Include text-embedded source files even when --apps slices the run."),
    ),
    skipBuild: Flag.Boolean("skip-build").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Reuse existing dist/ outputs where static instead of rebuilding."),
    ),
  },
  ({ apps, includeTextSources, skipBuild }) =>
    handleProof(
      Effect.gen(function* () {
        const repoRoot = yield* repoRootFromModule;
        yield* runProofP2({ repoRoot, appsFilter: apps, includeTextSources, skipBuild });
      }),
    ),
);

const p3Command = Command.make("p3", {}, () =>
  handleProof(
    Effect.gen(function* () {
      const repoRoot = yield* repoRootFromModule;
      yield* runProofP3({ repoRoot });
    }),
  ),
);

const rootCommand = Command.make("verify-gold-standard").pipe(
  Command.withSubcommands([p1Command, p2Command, p3Command]),
);

if (import.meta.main) {
  Command.run(rootCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
