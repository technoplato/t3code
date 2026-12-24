import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { SidebarInboxSortOrder } from "@t3tools/contracts/settings";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { mSource, msg } from "gt-react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/environmentMachineSymbols";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly icon: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>,
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly inboxSortOrder?: SidebarInboxSortOrder;
    readonly workingShelfEnabled?: boolean;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly onInboxSortOrderChange?: (sortOrder: SidebarInboxSortOrder) => void;
    readonly onSelectThreads?: () => void;
    readonly onStartMultiSelect?: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const onSelectThreads = props.onSelectThreads ?? props.onStartMultiSelect;
  const items: AppBarMenuItem[] = [
    ...(onSelectThreads
      ? [
          {
            id: "select-threads",
            title: resolve(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: onSelectThreads,
          },
        ]
      : []),
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.icon,
          selected: props.selectedEnvironmentId === environment.environmentId,
          onPress: () => props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  if (props.onInboxSortOrderChange) {
    const sortOrder = props.inboxSortOrder ?? "recent";
    const workingShelfEnabled = props.workingShelfEnabled !== false;
    const onSortChange = props.onInboxSortOrderChange;
    items.push({
      id: "sort",
      title: resolve(msg({ context: "noun, sort order menu" })`Sort`),
      items: [
        {
          id: "sort:recent",
          title: workingShelfEnabled ? resolve(msg("Recently done")) : resolve(msg("Manual order")),
          subtitle: workingShelfEnabled
            ? resolve(msg("Most recently finished first"))
            : resolve(msg("Your custom thread order")),
          selected: sortOrder === "recent",
          onPress: () => onSortChange("recent"),
        },
        {
          id: "sort:longest_waiting",
          title: resolve(msg("Longest waiting")),
          subtitle: resolve(msg("Longest waiting for you first")),
          selected: sortOrder === "longest_waiting",
          onPress: () => onSortChange("longest_waiting"),
        },
        {
          id: "sort:last_user_message",
          title: resolve(msg("My last message")),
          subtitle: resolve(msg("Most recent message you sent first")),
          selected: sortOrder === "last_user_message",
          onPress: () => onSortChange("last_user_message"),
        },
        {
          id: "sort:created_at",
          title: resolve(msg("Created")),
          subtitle: resolve(msg("Newest threads first")),
          selected: sortOrder === "created_at",
          onPress: () => onSortChange("created_at"),
        },
      ],
    });
  }

  if (props.onStartMultiSelect) {
    const onStartMultiSelect = props.onStartMultiSelect;
    items.push({
      id: "select-threads",
      title: resolve(msg("Select threads")),
      icon: "checkmark.circle",
      onPress: onStartMultiSelect,
    });
  }

  return items;
}
