import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectGroups,
  deriveProjectGroupLabel,
} from "@t3tools/client-runtime/state/project-grouping";
import { projectGroupThemeState } from "@t3tools/client-runtime/state/project-theme";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ProjectIconColor, type ProjectIconOverride } from "@t3tools/contracts/project";
import { projectMonogram } from "@t3tools/shared/projectMonogram";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { MOBILE_THEME_OPTIONS } from "../../lib/mobileTheme";
import {
  firstProjectEmoji,
  isValidMobileProjectMonogram,
  MOBILE_PROJECT_EMOJI_CATEGORIES,
  MOBILE_PROJECT_LUCIDE_ICON_OPTIONS,
  projectIconColorClassNames,
} from "../../lib/projectIcon";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useAppearancePreferences,
  usePublishedEnvironmentThemes,
} from "../settings/appearance/AppearancePreferencesProvider";
import {
  mobileThemeDisplayName,
  PreviewOrb,
} from "../settings/appearance/sections/ThemeAppearanceSection";

export type EditProjectSheetParams = {
  readonly environmentId: string;
  readonly projectId: string;
};

type IconEditorTab = "emoji" | "lucide" | "monogram";

const SWATCH_BG_CLASS: Record<ProjectIconColor, string> = {
  gray: "bg-gray-500",
  red: "bg-red-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  yellow: "bg-yellow-500",
  lime: "bg-lime-500",
  green: "bg-green-500",
  emerald: "bg-emerald-500",
  teal: "bg-teal-500",
  cyan: "bg-cyan-500",
  sky: "bg-sky-500",
  blue: "bg-blue-500",
  indigo: "bg-indigo-500",
  violet: "bg-violet-500",
  purple: "bg-purple-500",
  fuchsia: "bg-fuchsia-500",
  pink: "bg-pink-500",
  rose: "bg-rose-500",
};

function initialTabForIcon(icon: ProjectIconOverride | null | undefined): IconEditorTab {
  if (icon?.kind === "lucide") return "lucide";
  if (icon?.kind === "monogram") return "monogram";
  return "emoji";
}

function initialColorForIcon(icon: ProjectIconOverride | null | undefined): ProjectIconColor {
  if (icon?.kind === "lucide" || icon?.kind === "monogram") return icon.color;
  return "blue";
}

function iconsEqual(
  left: ProjectIconOverride | null | undefined,
  right: ProjectIconOverride | null | undefined,
): boolean {
  const a = left ?? null;
  const b = right ?? null;
  if (a === b) return true;
  if (a === null || b === null || a.kind !== b.kind) return false;
  if (a.kind === "emoji" && b.kind === "emoji") return a.emoji === b.emoji;
  if (a.kind === "lucide" && b.kind === "lucide") return a.name === b.name && a.color === b.color;
  if (a.kind === "monogram" && b.kind === "monogram") {
    return a.text === b.text && a.color === b.color;
  }
  return false;
}

export function EditProjectSheet({ route }: StaticScreenProps<EditProjectSheetParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const projects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const { environmentId, projectId } = route.params;

  const project =
    projects.find(
      (candidate) =>
        String(candidate.environmentId) === environmentId && String(candidate.id) === projectId,
    ) ?? null;

  if (!project) {
    return (
      <ScreenContent>
        <SheetHeader title={gt`Edit project`} onClose={() => navigation.goBack()} />
        <View className="flex-1 items-center justify-center bg-sheet px-6">
          <Text className="text-center text-sm text-foreground-muted">
            <T>Project not found.</T>
          </Text>
        </View>
      </ScreenContent>
    );
  }

  const groups = buildProjectGroups({ projects, settings: groupingSettings }, m);
  const group =
    groups.find((candidate) =>
      candidate.members.some(
        (member) =>
          member.project.environmentId === project.environmentId &&
          member.project.id === project.id,
      ),
    ) ?? null;
  const members: ReadonlyArray<EnvironmentProject> =
    group !== null && group.members.length > 0
      ? group.members.map((member) => member.project)
      : [project];
  const representative = group?.representative ?? project;
  const displayName =
    group !== null
      ? deriveProjectGroupLabel({
          groupKey: group.key,
          representative,
          members,
        })
      : project.title;

  return (
    <EditProjectSheetBody
      key={`${representative.environmentId}:${representative.id}`}
      representative={representative}
      members={members}
      displayName={displayName}
    />
  );
}

function EditProjectSheetBody(props: {
  readonly representative: EnvironmentProject;
  readonly members: ReadonlyArray<EnvironmentProject>;
  readonly displayName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const { representative, members, displayName } = props;
  const { themeAppearance, themeId: appThemeId } = useAppearancePreferences();
  const publishedThemes = usePublishedEnvironmentThemes();
  const serverConfigs = useServerConfigs();
  const initialIcon = representative.projectIcon ?? null;
  const initialThemeState = projectGroupThemeState(members);
  const initialThemeId = initialThemeState.kind === "uniform" ? initialThemeState.themeId : null;
  const canTheme = members.every(
    (member) =>
      serverConfigs.get(member.environmentId)?.environment.capabilities.projectThemes === true,
  );

  const [draftName, setDraftName] = useState(displayName);
  const [draftThemeId, setDraftThemeId] = useState<string | null>(initialThemeId);
  const [themeDirty, setThemeDirty] = useState(false);
  const [activeTab, setActiveTab] = useState<IconEditorTab>(() => initialTabForIcon(initialIcon));
  const [draftIcon, setDraftIcon] = useState<ProjectIconOverride | null>(initialIcon);
  const [resetToAuto, setResetToAuto] = useState(false);
  const [customEmojiInput, setCustomEmojiInput] = useState(
    initialIcon?.kind === "emoji" ? initialIcon.emoji : "",
  );
  const [selectedLucideName, setSelectedLucideName] = useState(
    initialIcon?.kind === "lucide" ? initialIcon.name : "archive",
  );
  const [selectedColor, setSelectedColor] = useState<ProjectIconColor>(() =>
    initialColorForIcon(initialIcon),
  );
  const [monogramText, setMonogramText] = useState(
    initialIcon?.kind === "monogram" ? initialIcon.text : projectMonogram(displayName),
  );
  const [isSaving, setIsSaving] = useState(false);

  const updateProject = useAtomCommand(projectEnvironment.update, {
    label: "project update",
    reportFailure: false,
  });

  const trimmedName = draftName.trim();
  const previewTitle = trimmedName || displayName;
  const nameChanged = trimmedName.length > 0 && trimmedName !== displayName;
  const iconChanged =
    !iconsEqual(draftIcon, initialIcon) || (resetToAuto && representative.faviconPath != null);
  const themeChanged =
    canTheme && (initialThemeState.kind === "mixed" ? themeDirty : draftThemeId !== initialThemeId);
  const hasCustomIcon = draftIcon !== null || (!resetToAuto && representative.faviconPath != null);
  const canSave =
    !isSaving && trimmedName.length > 0 && (nameChanged || iconChanged || themeChanged);

  const themeOptions: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
    ...MOBILE_THEME_OPTIONS.filter((option) => option.id !== "material-you").map((option) => ({
      id: option.id,
      label: mobileThemeDisplayName(option, m),
    })),
    ...publishedThemes.map((theme) => ({ id: theme.id, label: theme.label })),
  ];

  const selectEmoji = (emoji: string) => {
    void Haptics.selectionAsync();
    setResetToAuto(false);
    setCustomEmojiInput(emoji);
    setDraftIcon({ kind: "emoji", emoji });
  };

  const selectLucide = (name: string, color: ProjectIconColor) => {
    void Haptics.selectionAsync();
    setResetToAuto(false);
    setSelectedLucideName(name);
    setSelectedColor(color);
    setDraftIcon({ kind: "lucide", name, color });
  };

  const selectMonogram = (rawText: string, color: ProjectIconColor) => {
    setMonogramText(rawText);
    setSelectedColor(color);
    const normalized = rawText.normalize("NFKC").trim().toUpperCase();
    if (isValidMobileProjectMonogram(normalized)) {
      setResetToAuto(false);
      setDraftIcon({ kind: "monogram", text: normalized, color });
    }
  };

  const handleResetToAutomatic = () => {
    void Haptics.selectionAsync();
    setResetToAuto(true);
    setDraftIcon(null);
    setCustomEmojiInput("");
  };

  const handleSave = () => {
    if (!canSave) return;
    const denied = members.find(
      (member) => !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
    );
    if (denied) {
      Dialog.alert(
        gt`Failed to update project`,
        gt`This connection cannot change projects in this environment.`,
      );
      return;
    }

    setIsSaving(true);
    void (async () => {
      for (const member of members) {
        const result = await updateProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            ...(nameChanged ? { title: trimmedName } : {}),
            ...(iconChanged
              ? {
                  projectIcon: draftIcon,
                  ...(resetToAuto ? { faviconPath: null } : {}),
                }
              : {}),
            ...(themeChanged ? { themeId: draftThemeId } : {}),
          },
        });
        if (result._tag === "Failure") {
          setIsSaving(false);
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            Dialog.alert(
              gt`Failed to update "${{ project: member.title }}"`,
              error instanceof Error
                ? (errorDisplayMessage(error, m) ?? error.message)
                : gt`An error occurred.`,
            );
          }
          return;
        }
      }
      setIsSaving(false);
      navigation.goBack();
    })();
  };

  const tabs: ReadonlyArray<{ readonly key: IconEditorTab; readonly label: string }> = [
    { key: "emoji", label: gt({ context: "project icon picker tab" })`Emoji` },
    { key: "lucide", label: gt({ context: "project icon picker tab" })`Icon` },
    { key: "monogram", label: gt({ context: "project icon picker tab" })`Monogram` },
  ];

  const normalizedMonogram = monogramText.normalize("NFKC").trim().toUpperCase();
  const monogramValid = isValidMobileProjectMonogram(normalizedMonogram);

  return (
    <ScreenContent>
      <SheetHeader
        title={gt`Edit project`}
        onClose={() => navigation.goBack()}
        dismissDisabled={isSaving}
        confirm={{
          label: gt`Save`,
          disabled: !canSave,
          loading: isSaving,
          onPress: handleSave,
        }}
      />
      <ScreenScrollView
        className="flex-1 bg-sheet"
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{
          paddingTop: barOverlap + 12,
          paddingBottom: Math.max(insets.bottom, 20) + 24,
        }}
      >
        {/* Live preview card */}
        <View className="flex-row items-center gap-3.5 rounded-2xl border border-border bg-card px-4 py-3.5">
          <ProjectFavicon
            environmentId={representative.environmentId}
            projectTitle={previewTitle}
            workspaceRoot={representative.workspaceRoot}
            faviconPath={resetToAuto ? null : representative.faviconPath}
            projectIcon={draftIcon}
            size={44}
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="text-base font-t3-semibold text-foreground">
              {previewTitle}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {members.length > 1
                ? gt`${plural(
                    { count: members.length },
                    {
                      other: part`Applies across all ${{ count: members.length }} checkouts and their chats.`,
                    },
                  )}`
                : gt`Applies to all chats in this project.`}
            </Text>
          </View>
        </View>

        {/* Project name */}
        <View className="gap-2">
          <Text className="px-1 text-xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
            <T>Project name</T>
          </Text>
          <AppTextInput
            accessibilityLabel={gt`Project name`}
            className="min-h-11 rounded-xl border border-border bg-card px-3.5 text-base text-foreground"
            value={draftName}
            onChangeText={setDraftName}
            placeholder={gt`Project name`}
            returnKeyType="done"
            editable={!isSaving}
          />
        </View>

        {/* Project theme */}
        <View className="gap-2.5">
          <View className="flex-row items-center justify-between px-1">
            <Text className="text-xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
              <T>Window theme</T>
            </Text>
            {canTheme &&
            (draftThemeId !== null || (initialThemeState.kind === "mixed" && !themeDirty)) ? (
              <Pressable
                accessibilityRole="button"
                disabled={isSaving}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setDraftThemeId(null);
                  setThemeDirty(true);
                }}
                className="rounded-full px-2 py-1 active:opacity-60"
              >
                <Text className="text-xs font-t3-medium text-primary">
                  <T>Use app theme</T>
                </Text>
              </Pressable>
            ) : null}
          </View>
          {!canTheme ? (
            <Text className="px-1 text-xs text-foreground-muted">
              <T>Update the connected server to set per-project themes.</T>
            </Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  selected:
                    (initialThemeState.kind !== "mixed" || themeDirty) && draftThemeId === null,
                  disabled: isSaving,
                }}
                disabled={isSaving}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setDraftThemeId(null);
                  setThemeDirty(true);
                }}
                className={cn(
                  "min-h-11 flex-row items-center gap-2 rounded-xl border px-3 py-2",
                  (initialThemeState.kind !== "mixed" || themeDirty) && draftThemeId === null
                    ? "border-primary bg-primary/15"
                    : "border-border bg-card active:opacity-70",
                )}
              >
                <PreviewOrb
                  appearance={themeAppearance}
                  small
                  themeId={appThemeId}
                  extraThemes={publishedThemes}
                />
                <Text className="text-sm font-t3-medium text-foreground">
                  {initialThemeState.kind === "mixed" && !themeDirty ? gt`Mixed` : gt`App theme`}
                </Text>
              </Pressable>
              {themeOptions.map((option) => {
                const selected =
                  (initialThemeState.kind !== "mixed" || themeDirty) && draftThemeId === option.id;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: isSaving }}
                    disabled={isSaving}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setDraftThemeId(option.id);
                      setThemeDirty(true);
                    }}
                    className={cn(
                      "min-h-11 flex-row items-center gap-2 rounded-xl border px-3 py-2",
                      selected
                        ? "border-primary bg-primary/15"
                        : "border-border bg-card active:opacity-70",
                    )}
                  >
                    <PreviewOrb
                      appearance={themeAppearance}
                      small
                      themeId={option.id}
                      extraThemes={publishedThemes}
                    />
                    <Text className="text-sm font-t3-medium text-foreground">{option.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* Project icon */}
        <View className="gap-3">
          <View className="flex-row items-center justify-between px-1">
            <Text className="text-xs font-t3-semibold uppercase tracking-wide text-foreground-muted">
              <T>Icon</T>
            </Text>
            {hasCustomIcon ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleResetToAutomatic}
                className="rounded-full px-2 py-1 active:opacity-60"
              >
                <Text className="text-xs font-t3-medium text-primary">
                  <T>Reset to automatic</T>
                </Text>
              </Pressable>
            ) : null}
          </View>

          {/* Segmented mode selector */}
          <View className="flex-row gap-1.5 rounded-xl bg-subtle p-1">
            {tabs.map((tab) => {
              const selected = activeTab === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setActiveTab(tab.key);
                  }}
                  className={cn(
                    "min-h-9 flex-1 items-center justify-center rounded-lg px-2",
                    selected && "bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs",
                      selected
                        ? "font-t3-semibold text-foreground"
                        : "font-t3-medium text-foreground-muted",
                    )}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {activeTab === "emoji" ? (
            <View className="gap-3.5">
              <AppTextInput
                accessibilityLabel={gt`Custom emoji`}
                className="min-h-11 rounded-xl border border-border bg-card px-3.5 text-base text-foreground"
                value={customEmojiInput}
                onChangeText={(value) => {
                  setCustomEmojiInput(value);
                  const emoji = firstProjectEmoji(value);
                  if (emoji) {
                    setResetToAuto(false);
                    setDraftIcon({ kind: "emoji", emoji });
                  }
                }}
                placeholder={gt`Type or paste any emoji…`}
                editable={!isSaving}
              />
              {MOBILE_PROJECT_EMOJI_CATEGORIES.map((category) => (
                <View key={m(category.label)} className="gap-2">
                  <Text className="px-1 text-xs font-t3-medium text-foreground-muted">
                    {m(category.label)}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {category.emojis.map((item) => {
                      const selected =
                        draftIcon?.kind === "emoji" && draftIcon.emoji === item.emoji;
                      return (
                        <Pressable
                          key={item.emoji}
                          accessibilityRole="button"
                          accessibilityLabel={m(item.label)}
                          accessibilityState={{ selected }}
                          onPress={() => selectEmoji(item.emoji)}
                          className={cn(
                            "size-11 items-center justify-center rounded-xl border",
                            selected
                              ? "border-primary bg-primary/15"
                              : "border-border bg-card active:opacity-70",
                          )}
                        >
                          <Text allowFontScaling={false} className="text-[22px] leading-[26px]">
                            {item.emoji}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {activeTab === "lucide" ? (
            <View className="gap-3.5">
              <ColorSwatchGrid
                selectedColor={selectedColor}
                onSelect={(color) => selectLucide(selectedLucideName, color)}
              />
              <View className="flex-row flex-wrap gap-2">
                {MOBILE_PROJECT_LUCIDE_ICON_OPTIONS.map((option) => {
                  const selected = draftIcon?.kind === "lucide" && draftIcon.name === option.name;
                  return (
                    <Pressable
                      key={option.name}
                      accessibilityRole="button"
                      accessibilityLabel={option.name}
                      accessibilityState={{ selected }}
                      onPress={() => selectLucide(option.name, selectedColor)}
                      className={cn(
                        "size-11 items-center justify-center rounded-xl border",
                        selected
                          ? "border-primary bg-primary/15"
                          : "border-border bg-card active:opacity-70",
                      )}
                    >
                      <SymbolView
                        name={option.symbol}
                        size={20}
                        tintColorClassName={projectIconColorClassNames(selectedColor).tint}
                        type="monochrome"
                      />
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {activeTab === "monogram" ? (
            <View className="gap-3.5">
              <View className="gap-1.5">
                <AppTextInput
                  accessibilityLabel={gt`Monogram letters`}
                  className="min-h-11 rounded-xl border border-border bg-card px-3.5 font-mono text-base font-t3-bold text-foreground"
                  value={monogramText}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={6}
                  onChangeText={(value) => selectMonogram(value, selectedColor)}
                  placeholder={gt`1–2 letters`}
                  editable={!isSaving}
                />
                {monogramText.trim().length > 0 && !monogramValid ? (
                  <Text className="px-1 text-xs text-danger-foreground">
                    <T>Use 1 or 2 letters or digits.</T>
                  </Text>
                ) : null}
              </View>
              <ColorSwatchGrid
                selectedColor={selectedColor}
                onSelect={(color) => {
                  void Haptics.selectionAsync();
                  selectMonogram(monogramText, color);
                }}
              />
            </View>
          ) : null}
        </View>
      </ScreenScrollView>
    </ScreenContent>
  );
}

function ColorSwatchGrid(props: {
  readonly selectedColor: ProjectIconColor;
  readonly onSelect: (color: ProjectIconColor) => void;
}) {
  return (
    <View className="flex-row flex-wrap gap-2">
      {ProjectIconColor.literals.map((color) => {
        const selected = props.selectedColor === color;
        return (
          <Pressable
            key={color}
            accessibilityRole="button"
            accessibilityLabel={color}
            accessibilityState={{ selected }}
            onPress={() => props.onSelect(color)}
            className={cn(
              "size-9 items-center justify-center rounded-full border-2",
              selected ? "border-foreground" : "border-transparent active:opacity-75",
            )}
          >
            <View className={cn("size-6 rounded-full", SWATCH_BG_CLASS[color])} />
          </Pressable>
        );
      })}
    </View>
  );
}
