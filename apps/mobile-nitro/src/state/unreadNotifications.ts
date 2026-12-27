import { useAtomValue } from "@effect/atom-react";
import {
  deriveUnreadNotificationFromShell,
  sortUnreadNotifications,
  type UnreadNotificationItem,
} from "@t3tools/client-runtime/state/unread-notifications";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "./environments.ts";
import { environmentProjects, environmentThreadShells } from "./threads.ts";

export const unreadNotificationsAtom = Atom.make((get): ReadonlyArray<UnreadNotificationItem> => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  if (threads.length === 0) return [];

  const presentations = get(environmentPresentations.presentationsAtom);
  const projects = get(environmentProjects.projectsAtom);
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const nowMs = Date.now();
  const items: Array<UnreadNotificationItem> = [];
  for (const thread of threads) {
    const environmentLabel = presentations.get(thread.environmentId)?.entry.target.label ?? null;
    const item = deriveUnreadNotificationFromShell({
      environmentId: thread.environmentId,
      shell: thread.source,
      pendingSubagentRequest: thread.pendingSubagentRequest,
      projectTitle: projectTitleByKey.get(
        `${thread.environmentId}:${thread.projectId as ProjectId}`,
      ),
      environmentLabel,
      nowMs,
    });
    if (item !== null) {
      items.push(item);
    }
  }
  return sortUnreadNotifications(items);
}).pipe(Atom.withLabel("nitro:unread-notifications"));

export const unreadNotificationCountAtom = Atom.map(
  unreadNotificationsAtom,
  (items) => items.length,
).pipe(Atom.withLabel("nitro:unread-notification-count"));

export function useUnreadNotifications(): ReadonlyArray<UnreadNotificationItem> {
  return useAtomValue(unreadNotificationsAtom);
}
