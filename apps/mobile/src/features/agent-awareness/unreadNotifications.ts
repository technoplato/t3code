import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentShell } from "../../state/shell";
import { savedConnectionsByIdAtom } from "../../state/use-remote-environment-registry";
import {
  deriveUnreadNotificationFromShell,
  sortUnreadNotifications,
  type UnreadNotificationItem,
} from "./unreadNotifications.logic";

export const unreadNotificationsAtom = Atom.make((get): ReadonlyArray<UnreadNotificationItem> => {
  const connectedIds = get(connectedEnvironmentIdsAtom);
  if (connectedIds.length === 0) return [];

  const savedById = get(savedConnectionsByIdAtom);
  const projects = get(environmentProjects.projectsAtom);
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const items: Array<UnreadNotificationItem> = [];
  for (const environmentId of connectedIds) {
    const shellState = get(environmentShell.stateValueAtom(environmentId));
    if (Option.isNone(shellState.snapshot)) continue;
    const environmentLabel = savedById[environmentId]?.environmentLabel ?? null;
    for (const thread of shellState.snapshot.value.threads) {
      const item = deriveUnreadNotificationFromShell({
        environmentId,
        shell: thread,
        projectTitle: projectTitleByKey.get(`${environmentId}:${thread.projectId as ProjectId}`),
        environmentLabel,
      });
      if (item !== null) {
        items.push(item);
      }
    }
  }
  return sortUnreadNotifications(items);
}).pipe(Atom.withLabel("mobile:unread-notifications"));

export function useUnreadNotifications(): ReadonlyArray<UnreadNotificationItem> {
  return useAtomValue(unreadNotificationsAtom);
}

export function groupUnreadNotificationsByEnvironment(
  items: ReadonlyArray<UnreadNotificationItem>,
): ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly items: ReadonlyArray<UnreadNotificationItem>;
}> {
  const groups = new Map<
    EnvironmentId,
    { label: string | null; items: Array<UnreadNotificationItem> }
  >();
  for (const item of items) {
    const existing = groups.get(item.environmentId);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(item.environmentId, { label: item.environmentLabel, items: [item] });
    }
  }
  return [...groups.entries()].map(([environmentId, group]) => ({
    environmentId,
    label: group.label,
    items: group.items,
  }));
}
