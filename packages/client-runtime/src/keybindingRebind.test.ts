import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";

import {
  IDLE_KEYBINDING_REBIND_STATE,
  buildMobileCustomShortcutOverrides,
  cancelKeybindingRebind,
  captainOpenCommandForThreadId,
  captainThreadIdFromCommand,
  extractMobileCaptainShortcutCommands,
  findConflictingBindings,
  mobilePaletteKeyToKeybindingCommand,
  mobileShortcutLabelForPaletteItem,
  planAssignKeybinding,
  planResetKeybindingToDefault,
  planResolveConflictsRebind,
  planResolveConflictsRemove,
  planUnbindKeybinding,
  receiveCapturedShortcut,
  resetCurrentRebindTarget,
  resolveConflictWithRebind,
  resolveConflictWithRemove,
  selectPrimaryKeybindingsSource,
  startKeybindingCapture,
  unbindCurrentRebindTarget,
  whenClausesOverlap,
} from "./keybindingRebind.ts";

describe("whenClausesOverlap", () => {
  it("distinguishes mutually exclusive contexts from overlapping ones", () => {
    expect(whenClausesOverlap("terminalFocus", "!terminalFocus")).toBe(false);
    expect(whenClausesOverlap("previewFocus", "!terminalFocus && !previewFocus")).toBe(false);
    expect(whenClausesOverlap("!terminalFocus", "!terminalFocus && !previewFocus")).toBe(true);
    expect(whenClausesOverlap("", "!terminalFocus")).toBe(true);
    expect(whenClausesOverlap("false", "")).toBe(false);
    expect(whenClausesOverlap("usagePageOpen && isMac", "usagePageOpen && !isMac")).toBe(false);
  });
});

describe("planUnbindKeybinding", () => {
  it("emits a tombstone upsert when unbinding the last active rule for a command with defaults", () => {
    const custom = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+g", command: "terminal.toggle" }]),
    );
    const rule = custom.find((entry) => entry.command === "terminal.toggle")!;
    expect(planUnbindKeybinding(custom, rule)).toEqual({
      kind: "upsert",
      input: {
        command: "terminal.toggle",
        key: "mod+j",
        when: "false",
        replace: {
          command: "terminal.toggle",
          key: "mod+g",
        },
      },
    });
  });

  it("emits remove when a command has another active rule and target is custom", () => {
    const custom = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+j", command: "terminal.toggle" },
        { key: "f8", command: "terminal.toggle" },
      ]),
    );
    const extra = custom.find(
      (entry) => entry.command === "terminal.toggle" && entry.shortcut.key === "f8",
    )!;
    expect(planUnbindKeybinding(custom, extra)).toEqual({
      kind: "remove",
      input: {
        command: "terminal.toggle",
        key: "f8",
      },
    });
  });

  it("emits remove when a command has no default binding", () => {
    const custom = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+alt+p", command: "thread.popout" }]),
    );
    const rule = custom.find((entry) => entry.command === "thread.popout")!;
    expect(planUnbindKeybinding(custom, rule)).toEqual({
      kind: "remove",
      input: {
        command: "thread.popout",
        key: "mod+alt+p",
      },
    });
  });
});

describe("planAssignKeybinding and planResetKeybindingToDefault", () => {
  it("restores defaultWhen when rebinding an unassigned tombstone", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+s", command: "thread.settle", when: "false" },
      ]),
    );
    expect(
      planAssignKeybinding(keybindings, {
        command: "thread.settle",
        key: "mod+alt+s",
      }),
    ).toEqual({
      kind: "upsert",
      input: {
        command: "thread.settle",
        key: "mod+alt+s",
        when: "!terminalFocus",
        replace: {
          command: "thread.settle",
          key: "mod+shift+s",
          when: "false",
        },
      },
    });
  });

  it("resets a customized command back to its default key and when", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+alt+s", command: "thread.settle", when: "!terminalFocus" },
      ]),
    );
    expect(planResetKeybindingToDefault(keybindings, "thread.settle")).toEqual({
      kind: "upsert",
      input: {
        command: "thread.settle",
        key: "mod+shift+s",
        when: "!terminalFocus",
        replace: {
          command: "thread.settle",
          key: "mod+alt+s",
          when: "!terminalFocus",
        },
      },
    });
  });
});

describe("findConflictingBindings and conflict resolution state machine", () => {
  const defaults = compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);

  it("ignores tombstones and self-rebinding, and detects overlapping conflicts", () => {
    const withTombstone = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+j", command: "terminal.toggle", when: "false" },
      ]),
    );
    expect(
      findConflictingBindings(withTombstone, {
        command: "sidebar.toggle",
        key: "mod+j",
        platform: "MacIntel",
      }),
    ).toEqual([]);

    expect(
      findConflictingBindings(defaults, {
        command: "sidebar.toggle",
        key: "mod+b",
        platform: "MacIntel",
      }),
    ).toEqual([]);

    const conflicts = findConflictingBindings(defaults, {
      command: "sidebar.toggle",
      key: "mod+j",
      platform: "MacIntel",
    });
    expect(conflicts.map((entry) => entry.command)).toEqual(["terminal.toggle"]);
  });

  it("runs capture -> resolvingConflict -> remove conflicting shortcut cleanly", () => {
    const capturing = startKeybindingCapture(defaults, {
      command: "sidebar.toggle",
      title: "Sidebar: Toggle",
    });
    const collided = receiveCapturedShortcut(capturing, defaults, {
      key: "mod+j",
      platform: "MacIntel",
    });
    expect(collided.ops).toEqual([]);
    expect(collided.state.phase).toBe("resolvingConflict");
    if (collided.state.phase !== "resolvingConflict") return;
    expect(collided.state.conflicts.map((c) => c.command)).toEqual(["terminal.toggle"]);

    const resolved = resolveConflictWithRemove(collided.state, defaults);
    expect(resolved.state).toEqual(IDLE_KEYBINDING_REBIND_STATE);
    expect(resolved.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: "terminal.toggle",
          key: "mod+j",
          when: "false",
          replace: { command: "terminal.toggle", key: "mod+j" },
        },
      },
      {
        kind: "upsert",
        input: {
          command: "sidebar.toggle",
          key: "mod+j",
          replace: { command: "sidebar.toggle", key: "mod+b" },
        },
      },
    ]);
  });

  it("chains sequential rebinding for multiple conflicting commands and supports cancel/skip", () => {
    const keybindings = compileResolvedKeybindingsConfig([
      { key: "mod+b", command: "sidebar.toggle" },
      { key: "mod+d", command: "terminal.split", when: "terminalFocus" },
      { key: "mod+d", command: "diff.toggle", when: "!terminalFocus" },
    ]);
    const capturing = startKeybindingCapture(keybindings, {
      command: "sidebar.toggle",
      title: "Sidebar: Toggle",
    });
    const collided = receiveCapturedShortcut(capturing, keybindings, {
      key: "mod+d",
      platform: "MacIntel",
    });
    expect(collided.state.phase).toBe("resolvingConflict");
    if (collided.state.phase !== "resolvingConflict") return;
    expect(collided.state.conflicts.map((c) => c.command)).toEqual([
      "terminal.split",
      "diff.toggle",
    ]);

    const step1 = resolveConflictWithRebind(collided.state, keybindings, (cmd) => cmd);
    expect(step1.ops).toHaveLength(3);
    expect(step1.state.phase).toBe("capturing");
    if (step1.state.phase !== "capturing") return;
    expect(step1.state.target.command).toBe("terminal.split");
    expect(step1.state.target.displaced).toEqual({ index: 0, total: 2 });
    expect(step1.state.queue).toHaveLength(1);

    // Skipping the first displaced command advances to the second.
    const step2 = cancelKeybindingRebind(step1.state);
    expect(step2.phase).toBe("capturing");
    if (step2.phase !== "capturing") return;
    expect(step2.target.command).toBe("diff.toggle");
    expect(step2.target.displaced).toEqual({ index: 1, total: 2 });

    // Assigning a free key to the second finishes the flow.
    const finished = receiveCapturedShortcut(step2, keybindings, {
      key: "mod+alt+d",
      platform: "MacIntel",
    });
    expect(finished.state).toEqual(IDLE_KEYBINDING_REBIND_STATE);
    expect(finished.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: "diff.toggle",
          key: "mod+alt+d",
          when: "!terminalFocus",
          replace: { command: "diff.toggle", key: "mod+d", when: "false" },
        },
      },
    ]);
  });

  it("supports unbind and reset directly from capture state", () => {
    const custom = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+g", command: "terminal.toggle" }]),
    );
    const capturing = startKeybindingCapture(custom, {
      command: "terminal.toggle",
      title: "Terminal: Toggle",
    });
    const unbound = unbindCurrentRebindTarget(capturing, custom);
    expect(unbound.state).toEqual(IDLE_KEYBINDING_REBIND_STATE);
    expect(unbound.ops[0]?.kind).toBe("upsert");

    const reset = resetCurrentRebindTarget(capturing, custom);
    expect(reset.state).toEqual(IDLE_KEYBINDING_REBIND_STATE);
    expect(reset.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: "terminal.toggle",
          key: "mod+j",
          replace: { command: "terminal.toggle", key: "mod+g" },
        },
      },
    ]);
  });

  it("returns to capturing the displaced command when cancelling a secondary conflict mid-chain", () => {
    const keybindings = compileResolvedKeybindingsConfig([
      { key: "mod+b", command: "sidebar.toggle" },
      { key: "mod+d", command: "terminal.split", when: "terminalFocus" },
      { key: "mod+d", command: "diff.toggle", when: "!terminalFocus" },
      { key: "mod+j", command: "terminal.toggle" },
    ]);
    const capturing = startKeybindingCapture(keybindings, {
      command: "sidebar.toggle",
      title: "Sidebar: Toggle",
    });
    const collided = receiveCapturedShortcut(capturing, keybindings, {
      key: "mod+d",
      platform: "MacIntel",
    });
    expect(collided.state.phase).toBe("resolvingConflict");
    if (collided.state.phase !== "resolvingConflict") return;

    const step1 = resolveConflictWithRebind(collided.state, keybindings, (cmd) => cmd);
    expect(step1.state.phase).toBe("capturing");
    if (step1.state.phase !== "capturing") return;
    expect(step1.state.target.command).toBe("terminal.split");
    expect(step1.state.queue).toHaveLength(1);

    // Pressing a key that collides with another command enters a secondary conflict for terminal.split.
    const secondary = receiveCapturedShortcut(step1.state, keybindings, {
      key: "mod+j",
      platform: "MacIntel",
    });
    expect(secondary.state.phase).toBe("resolvingConflict");
    if (secondary.state.phase !== "resolvingConflict") return;
    expect(secondary.state.target.command).toBe("terminal.split");
    expect(secondary.state.queue).toHaveLength(1);

    // Cancelling the secondary conflict returns to capturing terminal.split without dropping diff.toggle.
    const backToCapture = cancelKeybindingRebind(secondary.state);
    expect(backToCapture.phase).toBe("capturing");
    if (backToCapture.phase !== "capturing") return;
    expect(backToCapture.target.command).toBe("terminal.split");
    expect(backToCapture.queue.map((item) => item.command)).toEqual(["diff.toggle"]);

    // Skipping terminal.split then advances to diff.toggle.
    const nextQueued = cancelKeybindingRebind(backToCapture);
    expect(nextQueued.phase).toBe("capturing");
    if (nextQueued.phase !== "capturing") return;
    expect(nextQueued.target.command).toBe("diff.toggle");
  });

  it("derives displaced currentRule from the actual unbind op when a conflicting command has another active rule", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+j", command: "terminal.toggle" },
        { key: "f8", command: "terminal.toggle" },
      ]),
    );
    const conflicts = findConflictingBindings(keybindings, {
      command: "sidebar.toggle",
      key: "f8",
      platform: "MacIntel",
    });
    expect(conflicts).toHaveLength(1);
    const plan = planResolveConflictsRebind(keybindings, {
      targetCommand: "sidebar.toggle",
      proposedKey: "f8",
      conflicts,
      resolveTitle: (cmd) => cmd,
    });
    expect(plan.ops[0]).toEqual({
      kind: "remove",
      input: { command: "terminal.toggle", key: "f8" },
    });
    expect(plan.displacedTargets[0]?.currentRule).toBeNull();
  });

  it("exposes pure conflict resolution planners directly", () => {
    const conflicts = findConflictingBindings(defaults, {
      command: "sidebar.toggle",
      key: "mod+j",
      platform: "MacIntel",
    });
    expect(
      planResolveConflictsRemove(defaults, {
        targetCommand: "sidebar.toggle",
        proposedKey: "mod+j",
        conflicts,
      }),
    ).toHaveLength(2);
    expect(
      planResolveConflictsRebind(defaults, {
        targetCommand: "sidebar.toggle",
        proposedKey: "mod+j",
        conflicts,
        resolveTitle: (cmd) => cmd,
      }).displacedTargets,
    ).toHaveLength(1);
  });
});

describe("mobile keybinding mapping helpers", () => {
  it("maps mobile palette keys to canonical commands and emits custom overrides only", () => {
    expect(mobilePaletteKeyToKeybindingCommand("newWindow")).toBe("window.new");
    expect(mobilePaletteKeyToKeybindingCommand("newTask")).toBe("chat.new");
    expect(mobilePaletteKeyToKeybindingCommand("toggleFullscreenComposer")).toBe(
      "composer.toggleFullscreen",
    );
    expect(mobilePaletteKeyToKeybindingCommand("unknown")).toBeNull();

    const defaults = compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
    expect(buildMobileCustomShortcutOverrides(defaults)).toEqual([]);
    expect(mobileShortcutLabelForPaletteItem("newWindow", defaults, true)).toBe("⇧⌘N");
    expect(mobileShortcutLabelForPaletteItem("toggleFullscreenComposer", defaults, true)).toBe(
      "⌥⌘X",
    );
    expect(mobilePaletteKeyToKeybindingCommand("toggleCaptainThreads")).toBe(
      "captain.toggleThreads",
    );
    expect(mobileShortcutLabelForPaletteItem("toggleCaptainThreads", defaults, true)).toBe("⌥⌘F");

    const customized = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+alt+w", command: "window.new" },
        { key: "mod+b", command: "sidebar.toggle", when: "false" },
      ]),
    );
    expect(buildMobileCustomShortcutOverrides(customized)).toEqual([
      {
        command: "newWindow",
        key: "w",
        meta: false,
        ctrl: false,
        alt: true,
        shift: false,
        mod: true,
      },
      {
        command: "toggleSidebar",
        key: "",
        meta: false,
        ctrl: false,
        alt: false,
        shift: false,
        mod: false,
      },
    ]);
    expect(mobileShortcutLabelForPaletteItem("newWindow", customized, true)).toBe("⌥⌘W");
    expect(mobileShortcutLabelForPaletteItem("toggleSidebar", customized, true)).toBeNull();
  });

  it("rebinds, unbinds cleanly without tombstones, and exports mobile overrides for captain shortcuts", () => {
    const mcpId = "mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529";
    const captainCmd = captainOpenCommandForThreadId(mcpId)!;
    expect(captainCmd).toBe(`captain.open.${mcpId}`);
    expect(captainThreadIdFromCommand(captainCmd)).toBe(mcpId);
    expect(mobilePaletteKeyToKeybindingCommand(captainCmd)).toBe(captainCmd);

    const defaults = compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);
    const capturing = startKeybindingCapture(defaults, {
      command: captainCmd,
      title: "Open captain: Captain T3",
    });

    // Bare unmodified key gets !terminalFocus && !editableFocus so typing is never hijacked.
    const bareAssigned = receiveCapturedShortcut(capturing, defaults, {
      key: "g",
      platform: "MacIntel",
    });
    expect(bareAssigned.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: captainCmd,
          key: "g",
          when: "!terminalFocus && !editableFocus",
        },
      },
    ]);

    // Modified chord gets !terminalFocus and detects conflicts against existing commands.
    const collided = receiveCapturedShortcut(capturing, defaults, {
      key: "mod+u",
      platform: "MacIntel",
    });
    expect(collided.state.phase).toBe("resolvingConflict");
    if (collided.state.phase !== "resolvingConflict") return;
    expect(collided.state.conflicts.map((entry) => entry.command)).toEqual(["usage.open"]);
    const resolved = resolveConflictWithRemove(collided.state, defaults);
    expect(resolved.ops.at(-1)).toEqual({
      kind: "upsert",
      input: {
        command: captainCmd,
        key: "mod+u",
        when: "!terminalFocus",
      },
    });

    // Unbinding a captain rule removes it cleanly without leaving a tombstone.
    const withCaptains = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+1", command: captainCmd, when: "!terminalFocus" },
        {
          key: "mod+shift+2",
          command: "captain.open.d9805f8b-3d92-469b-9e84-44ebf89b8cb4",
          when: "isDesktop",
        },
      ]),
    );
    const rule = withCaptains.find((entry) => entry.command === captainCmd)!;
    expect(planUnbindKeybinding(withCaptains, rule)).toEqual({
      kind: "remove",
      input: {
        command: captainCmd,
        key: "mod+shift+1",
        when: "!terminalFocus",
      },
    });

    // Mobile overrides include mobile-compatible captain bindings with titles and exclude isDesktop-only rules.
    const overrides = buildMobileCustomShortcutOverrides(withCaptains, {
      resolveCaptainTitle: (id) => (id === mcpId ? "Open captain: Captain T3" : undefined),
    });
    expect(overrides).toEqual([
      {
        command: captainCmd,
        key: "1",
        meta: false,
        ctrl: false,
        alt: false,
        shift: true,
        mod: true,
        title: "Open captain: Captain T3",
      },
    ]);
    expect(extractMobileCaptainShortcutCommands(overrides)).toEqual([captainCmd]);
    expect(mobileShortcutLabelForPaletteItem(captainCmd, withCaptains, true)).toBe("⇧⌘1");
  });

  it("recomputes automatic captain when guards across modified/bare rebinds and displaced conflicts", () => {
    const captainA = captainOpenCommandForThreadId("d9805f8b-3d92-469b-9e84-44ebf89b8cb4")!;
    const captainB = captainOpenCommandForThreadId(
      "mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529",
    )!;
    const captainCustom = captainOpenCommandForThreadId("11111111-1111-4111-8111-111111111111")!;
    const configured = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+alt+shift+7", command: captainA, when: "!terminalFocus" },
        { key: "q", command: captainB, when: "!terminalFocus && !editableFocus" },
        { key: "mod+alt+shift+6", command: captainCustom, when: "!terminalFocus && !previewFocus" },
      ]),
    );

    // Modified captain -> bare key adds !editableFocus so typing is never hijacked.
    const modToBare = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainA, title: "Open captain: A" }),
      configured,
      { key: "g", platform: "MacIntel" },
    );
    expect(modToBare.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: captainA,
          key: "g",
          when: "!terminalFocus && !editableFocus",
          replace: { command: captainA, key: "mod+alt+shift+7", when: "!terminalFocus" },
        },
      },
    ]);

    // Modified captain -> shift-only key also gets !editableFocus.
    const modToShiftBare = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainA, title: "Open captain: A" }),
      configured,
      { key: "shift+g", platform: "MacIntel" },
    );
    expect(modToShiftBare.ops[0]?.input.when).toBe("!terminalFocus && !editableFocus");

    // Bare captain -> modified chord drops !editableFocus so Cmd+Shift works in the composer.
    const bareToMod = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainB, title: "Open captain: B" }),
      configured,
      { key: "mod+alt+shift+8", platform: "MacIntel" },
    );
    expect(bareToMod.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: captainB,
          key: "mod+alt+shift+8",
          when: "!terminalFocus",
          replace: {
            command: captainB,
            key: "q",
            when: "!terminalFocus && !editableFocus",
          },
        },
      },
    ]);

    // Custom non-default when clause is preserved on rebind.
    const customRebind = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainCustom, title: "Open captain: Custom" }),
      configured,
      { key: "z", platform: "MacIntel" },
    );
    expect(customRebind.ops[0]?.input.when).toBe("!terminalFocus && !previewFocus");

    // Displaced modified captain conflict recomputes !editableFocus when reassigned to a bare key.
    const collideMod = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainB, title: "Open captain: B" }),
      configured,
      { key: "mod+alt+shift+7", platform: "MacIntel" },
    );
    expect(collideMod.state.phase).toBe("resolvingConflict");
    if (collideMod.state.phase !== "resolvingConflict") return;
    const step1 = resolveConflictWithRebind(
      collideMod.state,
      configured,
      (command) => `Label:${command}`,
    );
    expect(step1.state.phase).toBe("capturing");
    if (step1.state.phase !== "capturing") return;
    expect(step1.state.target.command).toBe(captainA);
    expect(step1.state.target.when).toBeUndefined();
    const step2 = receiveCapturedShortcut(step1.state, configured, {
      key: "h",
      platform: "MacIntel",
    });
    expect(step2.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: captainA,
          key: "h",
          when: "!terminalFocus && !editableFocus",
        },
      },
    ]);

    // Displaced bare captain conflict drops !editableFocus when reassigned to a modified chord.
    const collideBare = receiveCapturedShortcut(
      startKeybindingCapture(configured, { command: captainA, title: "Open captain: A" }),
      configured,
      { key: "q", platform: "MacIntel" },
    );
    expect(collideBare.state.phase).toBe("resolvingConflict");
    if (collideBare.state.phase !== "resolvingConflict") return;
    const bareStep1 = resolveConflictWithRebind(
      collideBare.state,
      configured,
      (command) => `Label:${command}`,
    );
    expect(bareStep1.state.phase).toBe("capturing");
    if (bareStep1.state.phase !== "capturing") return;
    expect(bareStep1.state.target.command).toBe(captainB);
    expect(bareStep1.state.target.when).toBeUndefined();
    const bareStep2 = receiveCapturedShortcut(bareStep1.state, configured, {
      key: "mod+alt+shift+9",
      platform: "MacIntel",
    });
    expect(bareStep2.ops).toEqual([
      {
        kind: "upsert",
        input: {
          command: captainB,
          key: "mod+alt+shift+9",
          when: "!terminalFocus",
        },
      },
    ]);
  });

  it("filters mobile captain overrides by platform and selects a connected keybindings source", () => {
    const macCaptain = captainOpenCommandForThreadId("d9805f8b-3d92-469b-9e84-44ebf89b8cb4")!;
    const linuxCaptain = captainOpenCommandForThreadId("11111111-1111-4111-8111-111111111111")!;
    const rules = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+1", command: macCaptain, when: "isMac && !terminalFocus" },
        { key: "mod+shift+2", command: linuxCaptain, when: "!isMac && !terminalFocus" },
      ]),
    );

    const iosOverrides = buildMobileCustomShortcutOverrides(rules, { platform: "MacIntel" });
    expect(extractMobileCaptainShortcutCommands(iosOverrides)).toEqual([macCaptain]);

    const androidOverrides = buildMobileCustomShortcutOverrides(rules, { platform: "Linux" });
    expect(extractMobileCaptainShortcutCommands(androidOverrides)).toEqual([linuxCaptain]);

    const offlineEnv = EnvironmentId.make("offline");
    const connectedEnv = EnvironmentId.make("connected");
    const preferredEnv = EnvironmentId.make("preferred");
    const selected = selectPrimaryKeybindingsSource([
      { environmentId: offlineEnv, connected: false, serverConfig: null },
      {
        environmentId: connectedEnv,
        connected: true,
        serverConfig: { keybindings: rules, captainKeybindings: true },
      },
    ]);
    expect(selected?.environmentId).toBe(connectedEnv);

    const prefersConnectedOverStaleOffline = selectPrimaryKeybindingsSource([
      {
        environmentId: offlineEnv,
        connected: false,
        serverConfig: { keybindings: [], captainKeybindings: false },
      },
      {
        environmentId: connectedEnv,
        connected: true,
        serverConfig: { keybindings: rules, captainKeybindings: true },
      },
    ]);
    expect(prefersConnectedOverStaleOffline?.environmentId).toBe(connectedEnv);

    const prefersExplicit = selectPrimaryKeybindingsSource(
      [
        {
          environmentId: connectedEnv,
          connected: true,
          serverConfig: { keybindings: rules, captainKeybindings: true },
        },
        {
          environmentId: preferredEnv,
          connected: true,
          serverConfig: { keybindings: [] },
        },
      ],
      preferredEnv,
    );
    expect(prefersExplicit?.environmentId).toBe(preferredEnv);
  });
});
