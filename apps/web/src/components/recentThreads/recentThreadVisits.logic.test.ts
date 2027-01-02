import { assert, describe, it } from "vite-plus/test";

import { recentThreadList } from "./recentThreadVisits.logic";

describe("recentThreadList", () => {
  it("never pads with unvisited threads and filters out non-openable keys", () => {
    const list = recentThreadList({
      windowVisits: [
        { key: "c", visitedAt: 300 },
        { key: "b", visitedAt: 200 },
        { key: "a", visitedAt: 100 },
      ],
      syncedVisits: [],
      openableKeys: new Set(["a", "c", "unvisited-1", "unvisited-2"]),
      currentKey: "c",
    });
    assert.deepEqual(list.keys, ["c", "a"]);
    assert.strictEqual(list.ownCount, 2);
  });

  it("merges synced visits with window visits by recency while pinning the current thread first", () => {
    const list = recentThreadList({
      windowVisits: [
        { key: "c", visitedAt: 150 },
        { key: "a", visitedAt: 100 },
      ],
      syncedVisits: [
        { key: "from-phone", visitedAt: 250 },
        { key: "c", visitedAt: 140 },
        { key: "subagent-excluded", visitedAt: 500 },
      ],
      openableKeys: new Set(["a", "c", "from-phone", "unvisited"]),
      currentKey: "c",
    });
    assert.deepEqual(list.keys, ["c", "from-phone", "a"]);
    assert.strictEqual(list.ownCount, 3);
  });

  it("returns the most recently visited thread first when the current route is not an openable thread", () => {
    const list = recentThreadList({
      windowVisits: [{ key: "a", visitedAt: 100 }],
      syncedVisits: [
        { key: "b", visitedAt: 200 },
        { key: "a", visitedAt: 90 },
      ],
      openableKeys: new Set(["a", "b"]),
      currentKey: "subagent-not-openable",
    });
    assert.deepEqual(list.keys, ["b", "a"]);
    assert.strictEqual(list.ownCount, 2);
  });
});
