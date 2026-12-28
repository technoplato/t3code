import { projectGroupThemeState } from "@t3tools/client-runtime/state/project-theme";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  MonitorIcon,
  MoonIcon,
  PaintbrushIcon,
  PaletteIcon,
  RotateCcwIcon,
  SunIcon,
  SwatchBookIcon,
} from "lucide-react";

import type { MessageResolver } from "../i18n/messages";
import { useCustomThemes } from "../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../hooks/useEnvironmentTheme";
import { useProjectGroupUpdate } from "../hooks/useProjectGroupUpdate";
import { getClientSettings, updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useEnvironmentsWithScope } from "../state/session";
import { getThemeDefinition, resolveThemeHalf } from "../themePalette";
import {
  clearProjectThemePreview,
  setProjectThemePreview,
  useActiveWindowProject,
} from "../windowTheme";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { ProjectFavicon } from "./ProjectFavicon";
import {
  findProjectThemeOption,
  useProjectThemeOptions,
  type ProjectThemeOption,
} from "./settings/projectThemeOptions";
import { toggleThemeEditorForTheme, useThemeEditorStore } from "./settings/themeEditorStore";
import {
  STANDARD_THEME_CARDS,
  getThemeCardDefinition,
  ThemePreviewCircle,
} from "./settings/ThemePreviewCircles";
import { stackedThreadToast, toastManager } from "./ui/toast";

export const PROJECT_THEME_CURRENT_GROUP = "project-theme:current";
const PROJECT_THEME_ANY_GROUP = "project-theme:any";
export const PROJECT_THEME_PICK_GROUP_PREFIX = "project-theme:pick:";
export const PROJECT_THEME_OPTION_VALUE_PREFIX = "project-theme-option:";
export const PROJECT_THEME_APP_OPTION_TOKEN = "__app__";

export function parseProjectThemePreviewItemValue(
  value: string | null,
): { readonly projectKey: string; readonly themeId: string | null } | null {
  if (!value || !value.startsWith(PROJECT_THEME_OPTION_VALUE_PREFIX)) return null;
  const rest = value.slice(PROJECT_THEME_OPTION_VALUE_PREFIX.length);
  const separator = rest.lastIndexOf(":");
  if (separator <= 0) return null;
  const projectKey = rest.slice(0, separator);
  const token = rest.slice(separator + 1);
  return {
    projectKey,
    themeId: token === PROJECT_THEME_APP_OPTION_TOKEN ? null : token,
  };
}

export const APPEARANCE_OPTIONS = [
  { mode: "system", label: msg("System"), icon: MonitorIcon },
  { mode: "light", label: msg("Light"), icon: SunIcon },
  { mode: "dark", label: msg("Dark"), icon: MoonIcon },
] as const;

export function notifyThemeSaveFailure(m: MessageResolver): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Couldn't save theme selection")),
      description: m(msg("Try again.")),
    }),
  );
}

// Reads its own source hooks so the compiler caches the cards on them. Taking the
// sources as arguments would leave it hook-free, and the compiler would cache nothing.
function useThemeCards() {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const seen = new Set<string>();
  return [
    ...STANDARD_THEME_CARDS.map((card) => ({ ...card, id: null })),
    ...[...BUILT_IN_THEMES, ...customThemes, ...environmentThemes]
      .filter((definition) => {
        if (seen.has(definition.id)) return false;
        seen.add(definition.id);
        return true;
      })
      .map(getThemeCardDefinition),
  ];
}

export function useCommandPaletteThemeItems(options?: {
  readonly projectGroups?: ReadonlyArray<SidebarProjectSnapshot>;
  readonly onBeginProjectThemeSave?: () => void;
  readonly onEndProjectThemeSave?: () => void;
}) {
  const {
    theme,
    themeHalves,
    resolvedTheme,
    appearanceMode,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
  } = useTheme();
  const themeCards = useThemeCards();
  const projectThemeOptions = useProjectThemeOptions();
  const projectThemesEnabled = useClientSettings((settings) => settings.projectThemesEnabled);
  const { project: activeWindowProject } = useActiveWindowProject();
  const { updateProjectGroup, canThemeProjectGroup } = useProjectGroupUpdate();
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const projectGroups = options?.projectGroups ?? [];
  const allMemberEnvironments = projectGroups.flatMap((group) => group.memberProjects);
  const operableEnvironmentIds = useEnvironmentsWithScope(
    allMemberEnvironments,
    AuthOrchestrationOperateScope,
  );
  const gt = useGT();
  const messages = useMessages();

  const canConfigureGroup = (group: SidebarProjectSnapshot) =>
    !group.archived &&
    canThemeProjectGroup(group.memberProjects) &&
    group.memberProjects.every((member) => operableEnvironmentIds.has(member.environmentId));

  const configurableGroups = projectGroups.filter(canConfigureGroup);
  const activeProjectGroup = activeWindowProject
    ? (projectGroups.find((group) =>
        group.memberProjects.some(
          (member) =>
            member.environmentId === activeWindowProject.environmentId &&
            member.id === activeWindowProject.id,
        ),
      ) ?? null)
    : null;
  const activeConfigurableGroup =
    activeProjectGroup && canConfigureGroup(activeProjectGroup) ? activeProjectGroup : null;

  const activeAppThemeId =
    getThemeDefinition(resolveThemeHalf(theme, themeHalves, resolvedTheme))?.id ?? "t3-code";
  const appThemeOption = findProjectThemeOption(projectThemeOptions, activeAppThemeId);

  const applyThemeToProjectGroup = async (
    group: SidebarProjectSnapshot,
    nextThemeId: string | null,
  ) => {
    options?.onBeginProjectThemeSave?.();
    const isActiveGroup = activeProjectGroup?.projectKey === group.projectKey;
    if (isActiveGroup) {
      setProjectThemePreview({ themeId: nextThemeId, projectName: group.displayName });
    }
    const turnedOn = nextThemeId !== null && !getClientSettings().projectThemesEnabled;
    if (turnedOn) {
      await updateClientSettings({ projectThemesEnabled: true });
    }
    const result = await updateProjectGroup(
      group.memberProjects,
      { themeId: nextThemeId },
      gt`Failed to update project theme`,
    );
    clearProjectThemePreview();
    options?.onEndProjectThemeSave?.();
    if (result._tag === "Success" && turnedOn) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt`Project themes turned on`,
        }),
      );
    }
  };

  const renderSwatchSet = (option: ProjectThemeOption | null) => {
    if (!option) return null;
    return (
      <span className="flex items-center gap-1" aria-hidden>
        {option.previews.map((preview) => (
          <ThemePreviewCircle
            key={preview.mode}
            colors={preview.colors}
            mode={preview.mode}
            className="size-3 border-0"
          />
        ))}
      </span>
    );
  };

  const buildThemePickerGroupsForProject = (
    group: SidebarProjectSnapshot,
    includeNestedTitle: boolean,
  ): ReadonlyArray<CommandPaletteGroup> => {
    const state = projectGroupThemeState(group.memberProjects);
    const assignedThemeId = state.kind === "uniform" ? state.themeId : null;
    const orderedOptions = [...projectThemeOptions].toSorted((left, right) => {
      const leftCurrent = left.id === assignedThemeId ? 0 : 1;
      const rightCurrent = right.id === assignedThemeId ? 0 : 1;
      return leftCurrent - rightCurrent;
    });

    const appDefaultItem: CommandPaletteActionItem = {
      kind: "action",
      value: `${PROJECT_THEME_OPTION_VALUE_PREFIX}${group.projectKey}:${PROJECT_THEME_APP_OPTION_TOKEN}`,
      title: gt`App theme`,
      ...(includeNestedTitle ? { nestedTitle: gt`Project theme: App theme` } : {}),
      description: appThemeOption?.label,
      searchTerms: [
        "app theme",
        "default",
        "reset",
        "inherit",
        group.displayName,
        ...(appThemeOption ? [appThemeOption.label] : []),
      ],
      icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
      titleTrailingContent: (
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-muted-foreground/70">
            {state.kind === "default" ? (
              <T context="the theme or mode in use now">Current</T>
            ) : (
              <T>App default</T>
            )}
          </span>
          {renderSwatchSet(appThemeOption)}
        </span>
      ),
      run: () => applyThemeToProjectGroup(group, null),
    };

    const optionItems: CommandPaletteActionItem[] = orderedOptions.map((option) => ({
      kind: "action",
      value: `${PROJECT_THEME_OPTION_VALUE_PREFIX}${group.projectKey}:${option.id}`,
      title: option.label,
      ...(includeNestedTitle ? { nestedTitle: gt`Project theme: ${{ theme: option.label }}` } : {}),
      description:
        option.previews.length === 1
          ? option.previews[0]!.mode === "light"
            ? gt`For light mode`
            : gt`For dark mode`
          : undefined,
      searchTerms: [
        option.label,
        option.id,
        ...option.searchAliases,
        group.displayName,
        "project theme",
        "window theme",
      ],
      icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
      titleTrailingContent: (
        <span className="flex shrink-0 items-center gap-2">
          {assignedThemeId === option.id ? (
            <span className="text-xs text-muted-foreground/70">
              <T context="the theme or mode in use now">Current</T>
            </span>
          ) : option.source === "custom" ? (
            <span className="text-xs text-muted-foreground/70">
              <T>This browser only</T>
            </span>
          ) : null}
          {renderSwatchSet(option)}
        </span>
      ),
      run: () => applyThemeToProjectGroup(group, option.id),
    }));

    const seedThemeId =
      assignedThemeId && assignedThemeId !== "t3-code"
        ? (getThemeDefinition(assignedThemeId)?.id ?? null)
        : activeAppThemeId !== "t3-code"
          ? activeAppThemeId
          : null;

    const customizeItem: CommandPaletteActionItem = {
      kind: "action",
      value: `project-theme-customize:${group.projectKey}`,
      title: gt`Customize this theme…`,
      searchTerms: ["customize", "edit", "theme editor", "colors", group.displayName],
      icon: <PaintbrushIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        clearProjectThemePreview();
        openThemeEditor({
          editingThemeId: null,
          seedThemeId,
          seedName: gt`${{ project: group.displayName }} theme`,
          initialAppearance: resolvedTheme,
          saveTarget: {
            kind: "project",
            projectName: group.displayName,
            members: group.memberProjects,
          },
        });
      },
    };

    return [
      {
        value: `${PROJECT_THEME_PICK_GROUP_PREFIX}${group.projectKey}`,
        label: gt`Theme for ${{ project: group.displayName }}`,
        items: [appDefaultItem, ...optionItems, customizeItem],
      },
    ];
  };

  const currentProjectThemeItem: CommandPaletteSubmenuItem | null = activeConfigurableGroup
    ? {
        kind: "submenu",
        value: "action:project-theme:current",
        searchTerms: [
          "project theme",
          "window theme",
          "color",
          "palette",
          activeConfigurableGroup.displayName,
        ],
        title: gt`Project theme: ${{ project: activeConfigurableGroup.displayName }}`,
        icon: <SwatchBookIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <SwatchBookIcon className={ADDON_ICON_CLASS} />,
        shortcutCommand: "theme.projectSelect",
        groups: buildThemePickerGroupsForProject(activeConfigurableGroup, true),
      }
    : null;

  const setThemeForProjectItem: CommandPaletteSubmenuItem | null =
    configurableGroups.length > 0
      ? {
          kind: "submenu",
          value: "action:project-theme:any",
          searchTerms: [
            "configure project themes",
            "set theme for a project",
            "project theme",
            "window theme",
            "any project",
          ],
          title: gt`Set theme for a project…`,
          icon: <SwatchBookIcon className={ITEM_ICON_CLASS} />,
          addonIcon: <SwatchBookIcon className={ADDON_ICON_CLASS} />,
          ...(activeConfigurableGroup === null ? { shortcutCommand: "theme.projectSelect" } : {}),
          groups: [
            {
              value: PROJECT_THEME_ANY_GROUP,
              label: gt`Set theme for a project`,
              items: configurableGroups.map((group) => {
                const state = projectGroupThemeState(group.memberProjects);
                const option =
                  state.kind === "uniform"
                    ? findProjectThemeOption(projectThemeOptions, state.themeId)
                    : null;
                const badge =
                  state.kind === "default"
                    ? gt`App theme`
                    : state.kind === "mixed"
                      ? gt`Mixed`
                      : (option?.label ?? gt`Unavailable here`);
                return {
                  kind: "submenu" as const,
                  value: `project-theme:select-project:${group.projectKey}`,
                  title: group.displayName,
                  searchTerms: [group.displayName, group.title, badge, "project theme"],
                  icon: <ProjectFavicon project={group} className="size-4" />,
                  addonIcon: <SwatchBookIcon className={ADDON_ICON_CLASS} />,
                  titleTrailingContent: (
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="text-xs text-muted-foreground/70">{badge}</span>
                      {renderSwatchSet(option)}
                    </span>
                  ),
                  groups: buildThemePickerGroupsForProject(group, false),
                };
              }),
            },
          ],
        }
      : null;

  const activeGroupThemeState = activeConfigurableGroup
    ? projectGroupThemeState(activeConfigurableGroup.memberProjects)
    : null;

  const resetCurrentProjectThemeItem: CommandPaletteActionItem | null =
    activeConfigurableGroup && activeGroupThemeState && activeGroupThemeState.kind !== "default"
      ? {
          kind: "action",
          value: "action:project-theme:reset-current",
          searchTerms: [
            "reset",
            "default",
            "clear",
            "remove",
            "project theme",
            activeConfigurableGroup.displayName,
          ],
          title: gt`Reset ${{ project: activeConfigurableGroup.displayName }} to app theme`,
          icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
          run: () => applyThemeToProjectGroup(activeConfigurableGroup, null),
        }
      : null;

  const toggleProjectThemesItem: CommandPaletteActionItem = {
    kind: "action",
    value: "action:toggle-project-themes",
    searchTerms: [
      "toggle",
      "per-project",
      "window themes",
      "project themes",
      "match window",
      "appearance",
    ],
    title: projectThemesEnabled ? gt`Turn off project themes` : gt`Turn on project themes`,
    icon: <SwatchBookIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "theme.projectToggle",
    run: () => updateClientSettings({ projectThemesEnabled: !projectThemesEnabled }),
  };

  const resolveProjectThemeSubmenuGroups = (
    groupValue: string | undefined,
  ): ReadonlyArray<CommandPaletteGroup> | null => {
    if (!groupValue) return null;
    if (groupValue === PROJECT_THEME_CURRENT_GROUP) {
      return currentProjectThemeItem?.groups ?? setThemeForProjectItem?.groups ?? null;
    }
    if (groupValue === PROJECT_THEME_ANY_GROUP) {
      return setThemeForProjectItem?.groups ?? null;
    }
    if (groupValue.startsWith(PROJECT_THEME_PICK_GROUP_PREFIX)) {
      const projectKey = groupValue.slice(PROJECT_THEME_PICK_GROUP_PREFIX.length);
      const group = configurableGroups.find((candidate) => candidate.projectKey === projectKey);
      if (!group) return null;
      return buildThemePickerGroupsForProject(
        group,
        activeConfigurableGroup?.projectKey === group.projectKey,
      );
    }
    return null;
  };

  const projectDisplayNameByKey = new Map(
    configurableGroups.map((group) => [group.projectKey, group.displayName] as const),
  );
  const projectAssignedThemeByKey = new Map(
    configurableGroups.map((group) => {
      const state = projectGroupThemeState(group.memberProjects);
      return [group.projectKey, state.kind === "uniform" ? state.themeId : null] as const;
    }),
  );

  const changeThemeItem: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:change-theme",
    searchTerms: ["change theme", "appearance", "colors", "palette"],
    title: gt`Change theme`,
    icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
    shortcutCommand: "theme.select",
    groups: [
      {
        value: "themes",
        label: gt`Change theme`,
        items: themeCards.map(({ id, label, previews }) => ({
          kind: "action",
          value: id === null ? "theme:standard" : `theme:palette:${id}`,
          title: label,
          description:
            previews.length === 1
              ? previews[0]!.mode === "light"
                ? gt`For light mode`
                : gt`For dark mode`
              : undefined,
          searchTerms: [label, "theme", "appearance"],
          icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
          titleTrailingContent: (
            <span className="flex shrink-0 items-center gap-2">
              {(themeHalves?.[resolvedTheme] ?? getThemeDefinition(theme)?.id ?? null) === id ? (
                <span className="text-xs text-muted-foreground/70">
                  <T context="the theme or mode in use now">Current</T>
                </span>
              ) : null}
              <span className="flex items-center gap-1" aria-hidden>
                {previews.map((preview) => (
                  <ThemePreviewCircle
                    key={preview.mode}
                    colors={preview.colors}
                    mode={preview.mode}
                    className="size-3 border-0"
                  />
                ))}
              </span>
            </span>
          ),
          run: async () => {
            const saved =
              previews.length === 1 && id !== null
                ? setThemeHalf(previews[0]!.mode, id)
                : setTheme(id ?? appearanceMode);
            if (!saved) notifyThemeSaveFailure(messages);
          },
        })),
      },
    ],
  };

  const changeAppearanceItem: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:change-appearance",
    searchTerms: ["change appearance", "light", "dark", "system", "mode", "toggle"],
    title: gt`Change appearance`,
    icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <MonitorIcon className={ADDON_ICON_CLASS} />,
    shortcutCommand: "appearance.cycle",
    groups: [
      {
        value: "appearance",
        label: gt`Change appearance`,
        items: APPEARANCE_OPTIONS.map(({ mode, label, icon: Icon }) => ({
          kind: "action",
          value: `appearance:${mode}`,
          title: messages(label),
          searchTerms: [messages(label), label, "appearance", "mode"],
          icon: <Icon className={ITEM_ICON_CLASS} />,
          titleTrailingContent:
            appearanceMode === mode ? (
              <span className="text-xs text-muted-foreground/70">
                <T context="the theme or mode in use now">Current</T>
              </span>
            ) : undefined,
          run: async () => {
            if (!setAppearanceMode(mode)) notifyThemeSaveFailure(messages);
          },
        })),
      },
    ],
  };

  const themeEditorItem: CommandPaletteActionItem = {
    kind: "action",
    value: "action:theme-editor",
    searchTerms: ["theme", "appearance", "colors", "palette", "customize"],
    title: gt`Toggle theme editor`,
    icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "themeEditor.toggle",
    run: async () => {
      toggleThemeEditorForTheme({
        theme,
        themeHalves,
        initialAppearance: resolvedTheme,
      });
    },
  };

  return {
    changeThemeItem,
    changeAppearanceItem,
    themeEditorItem,
    currentProjectThemeItem,
    setThemeForProjectItem,
    resetCurrentProjectThemeItem,
    toggleProjectThemesItem,
    resolveProjectThemeSubmenuGroups,
    projectDisplayNameByKey,
    projectAssignedThemeByKey,
  };
}
