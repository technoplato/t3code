import { describe, expect, it } from "vite-plus/test";

import { findHeldChanges, heldChangesMessage, historyContains } from "./held-changes.mjs";

const held = [
  { commit: "aaaa", name: "New mode", until: "its review passes", buildFrom: "release/clean" },
  { commit: "bbbb", name: "Other", until: "Monday", buildFrom: "release/clean" },
];

describe("changes held back from the devices", () => {
  it("finds only the held changes a version contains", () => {
    expect(findHeldChanges((commit) => commit === "aaaa", held)).toEqual([held[0]]);
    expect(findHeldChanges(() => false, held)).toEqual([]);
  });

  it("says what is held, until when, and where to build instead", () => {
    const message = heldChangesMessage([held[0]!]);
    expect(message).toContain("New mode");
    expect(message).toContain("its review passes");
    expect(message).toContain("release/clean");
  });

  it("reads the history, and never guesses when git cannot answer", () => {
    const git = (known: number, ancestor: number | null) => (command: string) =>
      command === "cat-file" ? known : ancestor;
    expect(historyContains(git(0, 0), "aaaa")).toBe(true);
    expect(historyContains(git(0, 1), "aaaa")).toBe(false);
    expect(historyContains(git(128, 0), "aaaa")).toBe(false);
    expect(() => historyContains(git(0, 128), "aaaa")).toThrow("aaaa");
    expect(() => historyContains(git(0, null), "aaaa")).toThrow("aaaa");
  });
});
