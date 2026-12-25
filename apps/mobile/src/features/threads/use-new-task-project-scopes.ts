import { useAtomValue } from "@effect/atom-react";
import {
  buildHomeProjectScopes,
  type HomeProjectScope,
  sortHomeProjectScopes,
} from "@t3tools/client-runtime/state/home-project-scopes";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { useMemo } from "react";

import { useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { environmentThreadShells } from "../../state/threads";

const sameScopes = (
  previous: ReadonlyArray<HomeProjectScope>,
  next: ReadonlyArray<HomeProjectScope>,
) =>
  previous.length === next.length && previous.every((scope, position) => scope === next[position]);

/**
 * The projects a new task can start in, the last used first. Threads change with every agent
 * message, but the order they decide rarely does, so only a screen that shows it listens to it.
 */
export function useNewTaskProjectScopes(): ReadonlyArray<HomeProjectScope> {
  const projects = useProjects();
  const messages = useMessages();
  const { sidebarProjectGroupingMode } = useMobileProjectGroupingSettings();
  const scopesAtom = useMemo(() => {
    const scopes = buildHomeProjectScopes(
      { projects, environmentId: null, projectGroupingMode: sidebarProjectGroupingMode },
      messages,
    );
    return Atom.make((get) =>
      sortHomeProjectScopes({
        scopes,
        threads: get(environmentThreadShells.threadShellsAtom),
        pendingTasks: [],
        projectSortOrder: "updated_at",
      }),
    ).pipe(Atom.withEquality(sameScopes));
  }, [messages, projects, sidebarProjectGroupingMode]);
  return useAtomValue(scopesAtom);
}
