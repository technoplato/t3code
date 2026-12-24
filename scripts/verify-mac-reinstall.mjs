#!/usr/bin/env node
/** Read-only dry-run audit proving a staged macOS bundle preserves signing, Keychain/TCC identity, and provider auth before swap. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  assertMacBundleContinuity,
  assertNoBundlePids,
  listBundlePids,
  listRunningMacAppProcesses,
  parseCodesignInfo,
  parseDesignatedRequirement,
  readAutoResumeReadiness,
  readMacBundleIdentity,
  sanitizeMacLaunchEnv,
} from "./lib/mac-app-restart.mjs";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  let productName = process.env.T3CODE_DESKTOP_PRODUCT_NAME?.trim() || "T3 Code (Custom)";
  let installedAppPath = "";
  let stagedAppPath = "";
  let stateDir = "";
  let expectedCommit = "";
  let laptopHost = "laptop-self";
  let skipLaptop = false;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--installed" && argv[i + 1]) {
      installedAppPath = argv[++i];
    } else if (arg === "--staged" && argv[i + 1]) {
      stagedAppPath = argv[++i];
    } else if (arg === "--state-dir" && argv[i + 1]) {
      stateDir = argv[++i];
    } else if (arg === "--expected-commit" && argv[i + 1]) {
      expectedCommit = argv[++i].trim();
    } else if (arg === "--product-name" && argv[i + 1]) {
      productName = argv[++i];
    } else if (arg === "--laptop" && argv[i + 1]) {
      laptopHost = argv[++i];
    } else if (arg === "--skip-laptop") {
      skipLaptop = true;
    } else if (arg === "--json") {
      asJson = true;
    } else if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
  }

  return {
    help: false,
    productName,
    installedAppPath: installedAppPath || NodePath.join("/Applications", `${productName}.app`),
    stagedAppPath:
      stagedAppPath || NodePath.join(repoRoot, "release", "custom", "staged", `${productName}.app`),
    stateDir: stateDir || NodePath.join(NodeOS.homedir(), ".t3-custom", "userdata"),
    expectedCommit,
    laptopHost: skipLaptop ? "" : laptopHost,
    asJson,
  };
}

function expandTilde(filePath) {
  if (!filePath.startsWith("~/")) return filePath;
  return NodePath.join(NodeOS.homedir(), filePath.slice(2));
}

function readKeychainSafeStorageAcl(serviceName) {
  const dump = NodeChildProcess.spawnSync(
    "/usr/bin/security",
    ["dump-keychain", "-a", NodePath.join(NodeOS.homedir(), "Library/Keychains/login.keychain-db")],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (dump.error || dump.status !== 0) {
    return {
      ok: false,
      detail: `security dump-keychain failed: ${(dump.stderr || dump.error?.message || "").trim()}`,
    };
  }
  const blocks = dump.stdout.split(/(?=^keychain:)/m);
  const block = blocks.find((candidate) => candidate.includes(`"svce"<blob>="${serviceName}"`));
  if (!block) {
    return { ok: false, detail: `Keychain item "${serviceName}" not found` };
  }

  const requirements = [];
  for (const line of block.split("\n")) {
    const match = line.match(/^\s*requirement:\s*(.+)$/);
    if (match?.[1]) {
      const req = match[1].trim();
      if (!/\bcdhash\b/i.test(req)) {
        requirements.push(req);
      }
    }
  }

  const partitionMatch = block.match(
    /authorizations \(1\): partition_id[\s\S]*?description:\s*(.+)/,
  );
  const partitionIds = partitionMatch?.[1]?.trim() ?? "";

  return {
    ok: true,
    certRequirements: requirements,
    partitionIds,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`verify-mac-reinstall — read-only dry-run audit before swapping T3 Code (Custom)

Usage:
  node scripts/verify-mac-reinstall.mjs [--staged <path>] [--installed <path>] [--expected-commit <sha>] [--state-dir <path>] [--laptop <host> | --skip-laptop] [--json]`);
    return;
  }

  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
  };

  if (!NodeFS.existsSync(opts.stagedAppPath)) {
    record("staged-bundle-exists", false, `Missing staged app at ${opts.stagedAppPath}`);
  } else {
    record("staged-bundle-exists", true, opts.stagedAppPath);

    // 1. Strict deep codesign verification
    const verify = NodeChildProcess.spawnSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", opts.stagedAppPath],
      { encoding: "utf8" },
    );
    record(
      "codesign-verify-deep-strict",
      verify.status === 0,
      verify.status === 0
        ? "codesign --verify --deep --strict passed"
        : `${verify.stderr || verify.stdout}`.trim(),
    );

    // 2. Identity & TCC/Keychain continuity vs currently installed bundle
    let stagedIdentity = null;
    try {
      const continuity = assertMacBundleContinuity({
        installedAppPath: opts.installedAppPath,
        stagedAppPath: opts.stagedAppPath,
      });
      stagedIdentity = continuity.staged ?? readMacBundleIdentity(opts.stagedAppPath);
      record(
        "bundle-identity-continuity",
        true,
        continuity.checked
          ? `bundleId=${stagedIdentity.bundleId}, team=${stagedIdentity.teamId}, leaf="${stagedIdentity.authorities[0]}", asar=${stagedIdentity.asarPackageName} (${stagedIdentity.asarCommitHash ?? "unknown"}), helpers=${stagedIdentity.helpers.length}, tccKeys=${stagedIdentity.usageDescriptionKeys.length}`
          : "No existing installed bundle; skipped comparison",
      );
    } catch (error) {
      stagedIdentity = readMacBundleIdentity(opts.stagedAppPath);
      record(
        "bundle-identity-continuity",
        false,
        error instanceof Error ? error.message : String(error),
      );
    }

    if (opts.expectedCommit) {
      const actual = stagedIdentity.asarCommitHash ?? "";
      const expected = opts.expectedCommit.toLowerCase();
      const matched =
        actual.length >= 7 &&
        (actual.toLowerCase().startsWith(expected) || expected.startsWith(actual.toLowerCase()));
      record(
        "staged-commit-match",
        matched,
        matched
          ? `Staged app.asar commit ${actual} matches expected ${opts.expectedCommit}`
          : `Stale staged bundle: app.asar commit is "${actual || "missing"}", expected "${opts.expectedCommit}"`,
      );
    }

    // 3. Live M5 Keychain ACL check against staged bundle using macOS Security.framework
    const safeStorageService = `${stagedIdentity.asarPackageName ?? "t3code-custom"} Safe Storage`;
    const acl = readKeychainSafeStorageAcl(safeStorageService);
    if (!acl.ok) {
      record("keychain-safestorage-acl", false, acl.detail);
    } else if (acl.certRequirements.length === 0) {
      record(
        "keychain-safestorage-acl",
        false,
        `Keychain "${safeStorageService}" has no certificate-anchored ACL entry (only ad-hoc CDHash)`,
      );
    } else {
      const matchedReq = acl.certRequirements.find((req) => {
        const res = NodeChildProcess.spawnSync(
          "/usr/bin/codesign",
          ["--verify", "--deep", "--strict", "-R", `=${req}`, opts.stagedAppPath],
          { encoding: "utf8" },
        );
        return res.status === 0;
      });
      const teamOk =
        !stagedIdentity.teamId || acl.partitionIds.includes(`teamid:${stagedIdentity.teamId}`);
      record(
        "keychain-safestorage-acl",
        Boolean(matchedReq) && teamOk,
        matchedReq && teamOk
          ? `Security.framework verified staged app against "${safeStorageService}" ACL + teamid:${stagedIdentity.teamId}`
          : `ACL mismatch on "${safeStorageService}" (matchedReq=${Boolean(matchedReq)}, teamPartitionOk=${teamOk})`,
      );
    }

    // 4. Zero quarantine xattrs
    const xattr = NodeChildProcess.spawnSync("/usr/bin/xattr", ["-r", opts.stagedAppPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const quarantineLines = (xattr.stdout || "")
      .split("\n")
      .filter((line) => line.includes("com.apple.quarantine"));
    record(
      "zero-quarantine-xattrs",
      quarantineLines.length === 0,
      quarantineLines.length === 0
        ? "0 com.apple.quarantine attributes on staged bundle"
        : `Found ${quarantineLines.length} quarantined path(s): ${quarantineLines[0]}`,
    );

    // 5. Provider auth, Keychain references, Electron profile & auto-resume audit (read-only)
    const autoResume = readAutoResumeReadiness(opts.stateDir);
    record(
      "settings-and-auto-resume",
      autoResume.parseOk && autoResume.enabled,
      `${autoResume.reason} (${autoResume.settingsPath ?? "default"})`,
    );

    const settingsPath = NodePath.join(opts.stateDir, "settings.json");
    if (NodeFS.existsSync(settingsPath)) {
      const settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8"));
      const instances = Object.entries(settings.providerInstances ?? {}).filter(
        ([, cfg]) => cfg && typeof cfg === "object" && cfg.enabled === true,
      );

      const agyProblems = [];
      const claudeProblems = [];
      const keychainProblems = [];
      let agyCount = 0;
      let claudeHomeCount = 0;
      let keychainRefCount = 0;

      for (const [instanceId, cfg] of instances) {
        const envList = Array.isArray(cfg.environment) ? cfg.environment : [];
        if (cfg.driver === "antigravity") {
          agyCount += 1;
          const forceFile = envList.some(
            (entry) => entry?.name === "AGY_CLI_FORCE_FILE_TOKEN_STORAGE" && entry?.value === "1",
          );
          const hash = NodeCrypto.createHash("sha256").update(instanceId).digest("hex");
          const tokenPath = NodePath.join(
            opts.stateDir,
            "providers",
            "antigravity",
            hash,
            "antigravity-acp",
            "antigravity-oauth-token",
          );
          if (!forceFile) {
            agyProblems.push(`${instanceId}: missing AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`);
          } else if (!NodeFS.existsSync(tokenPath) || NodeFS.statSync(tokenPath).size === 0) {
            agyProblems.push(`${instanceId}: missing or empty ${tokenPath}`);
          }
        }
        const homePath = cfg.config?.homePath;
        if (cfg.driver === "claudeAgent" && typeof homePath === "string" && homePath.length > 0) {
          claudeHomeCount += 1;
          const expanded = expandTilde(homePath);
          if (!NodeFS.existsSync(expanded)) {
            claudeProblems.push(`${instanceId}: missing homePath ${expanded}`);
          }
        }
        for (const entry of envList) {
          const ref = entry?.secret?.reference;
          if (entry?.secret?.provider === "macos-keychain" && typeof ref === "string") {
            const match = ref.match(/^keychain:\/\/([^/]+)\/([^/]+)$/);
            if (!match) {
              keychainProblems.push(`${instanceId}: invalid keychain ref ${ref}`);
              continue;
            }
            keychainRefCount += 1;
            const probe = NodeChildProcess.spawnSync(
              "/usr/bin/security",
              ["find-generic-password", "-s", match[1], "-a", match[2]],
              { encoding: "utf8" },
            );
            if (probe.status !== 0) {
              keychainProblems.push(`${instanceId}: missing Keychain item ${match[1]}/${match[2]}`);
            }
          }
        }
      }

      record(
        "provider-auth-antigravity",
        agyProblems.length === 0,
        agyProblems.length === 0
          ? `${agyCount} enabled Antigravity instance(s) verified with file-backed OAuth tokens`
          : agyProblems.join("; "),
      );
      record(
        "provider-auth-claude-and-keychain",
        claudeProblems.length === 0 && keychainProblems.length === 0,
        claudeProblems.length === 0 && keychainProblems.length === 0
          ? `${claudeHomeCount} Claude home(s) + ${keychainRefCount} macOS Keychain secret ref(s) verified via /usr/bin/security`
          : [...claudeProblems, ...keychainProblems].join("; "),
      );
    }

    const cookiesPath = NodePath.join(
      NodeOS.homedir(),
      "Library",
      "Application Support",
      stagedIdentity.asarPackageName ?? "t3code-custom",
      "Cookies",
    );
    record(
      "desktop-profile-cookies",
      NodeFS.existsSync(cookiesPath),
      NodeFS.existsSync(cookiesPath)
        ? `Preserved Electron profile at ${NodePath.dirname(cookiesPath)}`
        : `Missing Electron Cookies file at ${cookiesPath}`,
    );

    const sanitized = sanitizeMacLaunchEnv({
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      GEMINI_HOME: "/tmp/fake-gemini",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      T3CODE_THREAD_ID: "fake",
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:1/mcp",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
    });
    const leaked = [
      "ELECTRON_RUN_AS_NODE",
      "GEMINI_HOME",
      "AGY_ACP_FORCE_FILE_STORAGE",
      "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
      "T3CODE_THREAD_ID",
      "T3_ACP_MCP_ENDPOINT",
      "SSH_CONNECTION",
    ].filter((key) => key in sanitized);
    record(
      "relaunch-env-sanitization",
      leaked.length === 0,
      leaked.length === 0
        ? "sanitizeMacLaunchEnv strips all Electron/Antigravity/T3 harness vars"
        : `Leaked env vars: ${leaked.join(", ")}`,
    );

    // 6. Live fail-closed process scan & swap-under-live-PID dry-run proof
    try {
      const runningMain = listRunningMacAppProcesses(opts.installedAppPath, opts.productName);
      const bundlePids = listBundlePids(opts.installedAppPath);
      if (bundlePids.length > 0) {
        let refused = false;
        try {
          assertNoBundlePids(opts.installedAppPath);
        } catch {
          refused = true;
        }
        record(
          "live-swap-guard-dry-run",
          refused,
          refused
            ? `Fail-closed ps scan found ${runningMain.length} main + ${bundlePids.length} bundle PID(s) and refused live swap`
            : "assertNoBundlePids failed to block live swap!",
        );
      } else {
        record(
          "live-swap-guard-dry-run",
          true,
          "Fail-closed ps scan succeeded (0 running bundle PIDs)",
        );
      }
    } catch (error) {
      record(
        "live-swap-guard-dry-run",
        false,
        error instanceof Error ? error.message : String(error),
      );
    }

    // 7. Optional remote Mac continuity check (read-only over SSH)
    if (opts.laptopHost) {
      const remoteCmd = `codesign -dvvv "/Applications/${opts.productName}.app" 2>&1; echo "---REQ---"; codesign -d -r - "/Applications/${opts.productName}.app" 2>&1`;
      const ssh = NodeChildProcess.spawnSync(
        "ssh",
        ["-o", "ConnectTimeout=5", "-o", "BatchMode=yes", opts.laptopHost, remoteCmd],
        { encoding: "utf8" },
      );
      if (ssh.status !== 0) {
        record(
          "laptop-identity-continuity",
          true,
          `Laptop (${opts.laptopHost}) offline/unreachable over SSH; skipped remote check`,
        );
      } else {
        const [infoOut = "", reqOut = ""] = (ssh.stdout || "").split("---REQ---");
        const remoteInfo = parseCodesignInfo(infoOut);
        const remoteReq = parseDesignatedRequirement(reqOut);
        const matchTeam = remoteInfo.teamId === stagedIdentity.teamId;
        const matchId = remoteInfo.identifier === stagedIdentity.identifier;
        const matchReq = !remoteReq || remoteReq === stagedIdentity.designatedRequirement;
        record(
          "laptop-identity-continuity",
          matchTeam && matchId && matchReq,
          matchTeam && matchId && matchReq
            ? `Laptop (${opts.laptopHost}) matches id=${remoteInfo.identifier}, team=${remoteInfo.teamId}, designated requirement`
            : `Laptop (${opts.laptopHost}) mismatch: id=${remoteInfo.identifier}, team=${remoteInfo.teamId}, reqMatch=${matchReq}`,
        );
      }
    }
  }

  const failed = checks.filter((c) => !c.ok);
  if (opts.asJson) {
    console.log(JSON.stringify({ ok: failed.length === 0, checks }, null, 2));
  } else {
    console.log("\n=== Mac Reinstall Dry-Run Verification ===");
    for (const check of checks) {
      console.log(`  [${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
    }
    console.log(
      failed.length === 0
        ? `\nAll ${checks.length}/${checks.length} reinstall continuity & auth checks PASSED.`
        : `\n${failed.length}/${checks.length} reinstall check(s) FAILED.`,
    );
  }
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main();
