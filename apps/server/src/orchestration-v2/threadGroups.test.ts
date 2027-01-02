import { IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "vite-plus/test";
import { canShareGroup, newGroupFor } from "./threadGroups.ts";

it("keeps a Myanmar vowel sign with its letter when the name is cut", () => {
  const group = newGroupFor({
    title: `${"a".repeat(79)}ပါ`,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
  });
  assert.equal(group?.name, "a".repeat(79));
});

it("excludes promoted project and chief captains from sharing or minting groups", () => {
  const base = {
    title: "captain of captains",
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-captain"),
    },
  } as const;
  assert.isTrue(canShareGroup(base));
  const promotedAt = IsoDateTime.make("2026-12-30T22:18:08.000Z");
  for (const captain of [{ promotedAt }, { promotedAt, kind: "chief" as const }]) {
    assert.isFalse(canShareGroup({ ...base, captain }));
    assert.isUndefined(newGroupFor({ ...base, captain }));
  }
});
