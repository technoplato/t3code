import { useGT } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { HoverEffect } from "../../components/ui/HoverEffect";
import { IS_RUNNING_ON_VISION } from "../../native/vision";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SidebarInboxSortOrder } from "@t3tools/contracts/settings";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";

export function ThreadListFilters(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly inboxSortOrder: SidebarInboxSortOrder;
  readonly workingShelfEnabled: boolean;
  readonly selectionMode?: boolean;
  readonly selectionActive?: boolean;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onInboxSortOrderChange: (sortOrder: SidebarInboxSortOrder) => void;
  readonly onStartMultiSelect?: () => void;
  readonly onToggleSelectionMode?: () => void;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  const selectedProject = props.projects.find(
    (project) => project.key === props.selectedProjectKey,
  );
  const defaultSortLabel = props.workingShelfEnabled ? gt`Recently done` : gt`Manual order`;
  const sortLabel =
    props.inboxSortOrder === "longest_waiting" ? gt`Longest waiting` : defaultSortLabel;
  const selectionActive = props.selectionActive ?? props.selectionMode === true;
  const onToggleSelection = props.onToggleSelectionMode ?? props.onStartMultiSelect;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
    >
      <ListFilterMenu
        label={sortLabel}
        accessibilityLabel={gt`Sort active threads`}
        active={props.inboxSortOrder !== "recent"}
        actions={[
          {
            id: "recent",
            title: defaultSortLabel,
            state: props.inboxSortOrder === "recent" ? "on" : "off",
          },
          {
            id: "longest_waiting",
            title: gt`Longest waiting`,
            state: props.inboxSortOrder === "longest_waiting" ? "on" : "off",
          },
        ]}
        onSelect={(id) => {
          if (id === "recent" || id === "longest_waiting") {
            props.onInboxSortOrderChange(id);
          }
        }}
      />
      <ListFilterMenu
        label={selectedEnvironment?.label ?? gt`All environments`}
        accessibilityLabel={gt`Filter threads by environment`}
        active={selectedEnvironment !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            state: props.selectedEnvironmentId === null ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: environment.label,
            image: environment.icon,
            state:
              environment.environmentId === props.selectedEnvironmentId
                ? ("on" as const)
                : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentChange(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentChange(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={selectedProject?.label ?? gt`All projects`}
        accessibilityLabel={gt`Filter threads by project`}
        active={selectedProject !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All projects`,
            state: props.selectedProjectKey === null ? "on" : "off",
          },
          ...props.projects.map((project) => ({
            id: JSON.stringify(project.key),
            title: project.label,
            state: project.key === props.selectedProjectKey ? ("on" as const) : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onProjectChange(null);
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onProjectChange(project.key);
          }
        }}
      />
      {props.selectedEnvironmentId !== null ||
      props.selectedProjectKey !== null ||
      props.inboxSortOrder !== "recent" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          className={
            IS_RUNNING_ON_VISION
              ? "h-11 w-11 items-center justify-center rounded-full"
              : "h-8 w-8 items-center justify-center"
          }
          onPress={() => {
            props.onEnvironmentChange(null);
            props.onProjectChange(null);
            props.onInboxSortOrderChange("recent");
          }}
        >
          <HoverEffect shape="circle" />
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {onToggleSelection ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={onToggleSelection}
        />
      ) : null}
    </ScrollView>
  );
}
