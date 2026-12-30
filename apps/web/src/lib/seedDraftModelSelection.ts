import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isInstanceAllowedForProjectCarry } from "@t3tools/shared/modelRouting";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  store.applyStickyState(draftId);
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  const rawStickyProvider = useComposerDraftStore.getState().stickyActiveProvider ?? null;
  const hasAllowedStickyProvider =
    rawStickyProvider !== null &&
    (settings === undefined ||
      isInstanceAllowedForProjectCarry({
        instanceId: rawStickyProvider,
        provider: providers.find((candidate) => candidate.instanceId === rawStickyProvider),
        settings,
        projectId: projectRef.projectId,
      }));
  const defaultSelection = settings
    ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
        .defaultModelSelection
    : (project?.defaultModelSelection ?? null);
  const fallbackProjectSelection = settings
    ? resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)
    : null;
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      defaultSelection ?? (hasAllowedStickyProvider || !settings ? null : fallbackProjectSelection),
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now: Date.now(),
  });
  const selection =
    (resolution.fallback ? resolution.selection : defaultSelection) ??
    (!hasAllowedStickyProvider && rawStickyProvider !== null ? fallbackProjectSelection : null);
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
  else if (!hasAllowedStickyProvider && rawStickyProvider !== null) {
    store.setModelSelection(draftId, null);
  }
}
