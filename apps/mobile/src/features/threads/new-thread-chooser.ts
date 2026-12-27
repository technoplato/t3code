import { workspaceRoutesOf } from "../layout/workspace-overlay-routes";

type Route = { readonly name: string; readonly params?: object | undefined };

const CHOOSER = { name: "NewTaskProject", params: { startFresh: true } } as const;

/** Links carry `startFresh` as text, the app itself as a boolean. */
export function startsFresh(value: unknown): boolean {
  const first = Array.isArray(value) ? value[0] : value;
  return first === true || first === "1";
}

/**
 * How the app icon's New chat, the New Thread shortcut and the control reach the project chooser:
 * it is already on top, it goes over the workspace, or it takes the place of the open sheets.
 */
export function newThreadChooserStep<R extends Route>(routes: readonly R[]) {
  const { workspace, overlays } = workspaceRoutesOf(routes);
  const top = overlays.at(-1);
  if (top === undefined) return { kind: "navigate", route: CHOOSER } as const;
  const params = (top.params ?? {}) as Record<string, unknown>;
  // A chooser opened for shared content or a saved draft would not start a new thread.
  if (
    top.name === CHOOSER.name &&
    params.incomingShareId === undefined &&
    params.draftId === undefined &&
    startsFresh(params.startFresh)
  ) {
    return { kind: "stay" } as const;
  }
  return { kind: "reset", routes: [...workspace, CHOOSER] } as const;
}

/** The new thread's screen for the project he picked; a fresh start never reopens the last draft. */
export function pickedProjectThread(input: {
  readonly project: { readonly environmentId: string; readonly id: string };
  readonly startFresh: boolean;
  readonly newRequestId: () => string;
  readonly draftId?: string | undefined;
  readonly incomingShareId?: string | undefined;
}) {
  return {
    name: "Thread",
    params: {
      draft: {
        ...(input.startFresh ? { requestId: input.newRequestId() } : {}),
        environmentId: String(input.project.environmentId),
        projectId: String(input.project.id),
        draftId: input.draftId,
        incomingShareId: input.incomingShareId,
      },
    },
  } as const;
}
