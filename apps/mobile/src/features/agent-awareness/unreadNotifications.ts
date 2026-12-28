import { useAtomValue } from "@effect/atom-react";
import {
  createUnreadNotificationPreviewsAtom,
  deriveUnreadNotifications,
  encodeUnreadNotificationPreviewTargets,
  type UnreadNotificationItem,
} from "@t3tools/client-runtime/state/unread-notifications";
import type { OrchestrationV2ThreadHistoryPreview } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { savedConnectionsByIdAtom } from "../../state/use-remote-environment-registry";

export const unreadNotificationsAtom = Atom.make((get): ReadonlyArray<UnreadNotificationItem> => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  if (threads.length === 0) return [];

  const savedById = get(savedConnectionsByIdAtom);
  const projects = get(environmentProjects.projectsAtom);
  const delegatedUnderParent = get(environmentThreadShells.delegatedUnderParentAtom);
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  return deriveUnreadNotifications({
    threads,
    projectTitleByKey,
    environmentLabelOf: (environmentId) => savedById[environmentId]?.environmentLabel ?? null,
    delegatedUnderParent,
    nowMs: Date.now(),
  });
}).pipe(Atom.withLabel("mobile:unread-notifications"));

export const unreadNotificationCountAtom = Atom.map(
  unreadNotificationsAtom,
  (items) => items.length,
).pipe(Atom.withLabel("mobile:unread-notification-count"));

export function useUnreadNotifications(): ReadonlyArray<UnreadNotificationItem> {
  return useAtomValue(unreadNotificationsAtom);
}

const unreadNotificationPreviewsByTargetsAtom = createUnreadNotificationPreviewsAtom(
  orchestrationEnvironment.threadHistoryPreviews,
);

export function useUnreadNotificationPreviews(
  items: ReadonlyArray<UnreadNotificationItem>,
): ReadonlyMap<string, OrchestrationV2ThreadHistoryPreview> {
  const targetsKey = encodeUnreadNotificationPreviewTargets(items);
  return useAtomValue(unreadNotificationPreviewsByTargetsAtom(targetsKey));
}
