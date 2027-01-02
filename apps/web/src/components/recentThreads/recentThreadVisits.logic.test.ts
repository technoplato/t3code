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

  it("prioritizes this window's visits ahead of newer cross-device synced visits", () => {
    const list = recentThreadList({
      windowVisits: [
        { key: "c", visitedAt: 150 },
        { key: "a", visitedAt: 100 },
      ],
      syncedVisits: [
        { key: "from-phone-newer", visitedAt: 999 },
        { key: "from-ipad-older", visitedAt: 250 },
        { key: "c", visitedAt: 140 },
        { key: "subagent-excluded", visitedAt: 500 },
      ],
      openableKeys: new Set(["a", "c", "from-phone-newer", "from-ipad-older", "unvisited"]),
      currentKey: "c",
    });
    assert.deepEqual(list.keys, ["c", "a", "from-phone-newer", "from-ipad-older"]);
    assert.strictEqual(list.ownCount, 2);
  });

  it("prefers window visit when current route is not openable, else synced recency", () => {
    const withWindowVisit = recentThreadList({
      windowVisits: [{ key: "a", visitedAt: 100 }],
      syncedVisits: [
        { key: "b", visitedAt: 200 },
        { key: "a", visitedAt: 90 },
      ],
      openableKeys: new Set(["a", "b"]),
      currentKey: "subagent-not-openable",
    });
    assert.deepEqual(withWindowVisit.keys, ["a", "b"]);
    assert.strictEqual(withWindowVisit.ownCount, 1);

    const coldWindow = recentThreadList({
      windowVisits: [],
      syncedVisits: [
        { key: "a", visitedAt: 90 },
        { key: "b", visitedAt: 200 },
      ],
      openableKeys: new Set(["a", "b"]),
      currentKey: null,
    });
    assert.deepEqual(coldWindow.keys, ["b", "a"]);
    assert.strictEqual(coldWindow.ownCount, 0);
  });
});
