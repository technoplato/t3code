import { useAtomValue } from "@effect/atom-react";
import {
  deriveUnreadNotificationFromShell,
  sortUnreadNotifications,
  type UnreadNotificationItem,
} from "@t3tools/client-runtime/state/unread-notifications";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { savedConnectionsByIdAtom } from "../../state/use-remote-environment-registry";

export const unreadNotificationsAtom = Atom.make((get): ReadonlyArray<UnreadNotificationItem> => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  if (threads.length === 0) return [];

  const savedById = get(savedConnectionsByIdAtom);
  const projects = get(environmentProjects.projectsAtom);
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const nowMs = Date.now();
  const items: Array<UnreadNotificationItem> = [];
  for (const thread of threads) {
    const item = deriveUnreadNotificationFromShell({
      environmentId: thread.environmentId,
      shell: thread.source,
      pendingSubagentRequest: thread.pendingSubagentRequest,
      projectTitle: projectTitleByKey.get(
        `${thread.environmentId}:${thread.projectId as ProjectId}`,
      ),
      environmentLabel: savedById[thread.environmentId]?.environmentLabel ?? null,
      nowMs,
    });
    if (item !== null) {
      items.push(item);
    }
  }
  return sortUnreadNotifications(items);
}).pipe(Atom.withLabel("mobile:unread-notifications"));

export const unreadNotificationCountAtom = Atom.map(
  unreadNotificationsAtom,
  (items) => items.length,
).pipe(Atom.withLabel("mobile:unread-notification-count"));

export function useUnreadNotifications(): ReadonlyArray<UnreadNotificationItem> {
  return useAtomValue(unreadNotificationsAtom);
}
