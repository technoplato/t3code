import { EnvironmentId, IsoDateTime, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadGroupDestinationsCache,
  placePinnedGroups,
  threadGroupDestinations,
} from "./threadGroups.ts";

describe("placePinnedGroups", () => {
  const launchGroup = { id: "launch-group", name: "captain of captains voice router" };
  const promotedAt = IsoDateTime.make("2026-12-30T22:18:08.000Z");

  it("hoists unpinned groupmates of normal pinned threads, never via or into a captain", () => {
    const pinnedNormal = { id: "p-normal", group: { id: "g1", name: "Work" } };
    const activeNormal = { id: "a-normal", group: { id: "g1", name: "Work" } };
    const pinnedChief = {
      id: "chief",
      group: launchGroup,
      captain: { promotedAt, kind: "chief" as const },
    };
    const unpinnedLauncher = { id: "voice-router", group: launchGroup };
    const unpinnedCaptain = {
      id: "project-captain",
      group: { id: "g1", name: "Work" },
      captain: { promotedAt },
    };

    const pinned = [pinnedNormal, pinnedChief];
    const active = [activeNormal, unpinnedLauncher, unpinnedCaptain];
    placePinnedGroups(pinned, active);

    expect(pinned.map((t) => t.id)).toEqual(["p-normal", "chief", "a-normal"]);
    expect(active.map((t) => t.id)).toEqual(["voice-router", "project-captain"]);
  });
});

describe("threadGroupDestinations", () => {
  it("offers a new thread only where one can start, and names machines when they differ", () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const offline = EnvironmentId.make("offline");
    const web = ProjectId.make("web");
    const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
      threadGroupDestinations({
        members: members.map(([environmentId, projectId]) => ({
          environmentId,
          projectId: ProjectId.make(projectId),
        })),
        // The offline machine and the archived project take no new thread.
        projectLabel: ({ environmentId, projectId }) =>
          environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
        environmentLabel: (environmentId) => `Machine ${environmentId}`,
      });

    // One place to start: the menu item opens its draft with no submenu.
    expect(
      destinations([
        [local, "web"],
        [local, "web"],
        [offline, "web"],
        [local, "archived"],
      ]),
    ).toEqual([
      {
        projectRef: { environmentId: local, projectId: web },
        projectLabel: "Project web",
        environmentLabel: null,
      },
    ]);
    expect(
      destinations([
        [local, "web"],
        [remote, "web"],
      ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
    ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
  });

  it("keeps a group's destinations while they stay the same", () => {
    const local = EnvironmentId.make("local");
    const member = (groupId: string, projectId: string, archivedAt: string | null = null) => ({
      group: { id: groupId, name: groupId },
      archivedAt,
      environmentId: local,
      projectId: ProjectId.make(projectId),
    });
    const read = createThreadGroupDestinationsCache();
    const options = {
      projectLabel: ({ projectId }: { projectId: string }) => `Project ${projectId}`,
      environmentLabel: () => null,
    };
    const first = read({ ...options, threads: [member("A", "web"), member("B", "api")] });
    // A new member in an existing project, and a change to another group, keep A's array.
    const second = read({
      ...options,
      threads: [member("A", "web"), member("A", "web"), member("B", "docs")],
    });
    expect(second("A")).toBe(first("A"));
    expect(second("B").map((destination) => destination.projectLabel)).toEqual(["Project docs"]);
    // Archived members offer no destination.
    expect(read({ ...options, threads: [member("A", "web", "2026-01-01")] })("A")).toEqual([]);
  });
});
