import { useAtomValue } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import {
  collectProvenanceFileSpans,
  formatProvenanceDisplayText,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenanceMaskSeed,
  provenancePrimaryPrompt,
  safeProvenanceMoments,
  shortProvenanceSha,
} from "@t3tools/client-runtime/provenance";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Provenance } from "@t3tools/contracts/provenance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { SingleScreenStack } from "../../navigation/createSheetSplitNavigator.tsx";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { openUrl } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { EntityMaskBadge } from "../../ui/EntityMaskBadge.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

const NO_LINK_NAMES = Atom.make(AsyncResult.initial<{ readonly links: [] }>());

export function FileProvenanceSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly relativePath: string;
  readonly entries: ReadonlyArray<Provenance>;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const title = m(msg("Why this exists"));
  const parentNavigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const offered = offersLinkedEnvironments(presentations.get(props.environmentId)?.serverConfig);
  const names = useAtomValue(
    offered
      ? peerLinkEnvironment.names({ environmentId: props.environmentId, input: {} })
      : NO_LINK_NAMES,
  );
  const links = AsyncResult.getOrElse(names, () => null)?.links ?? [];

  const openThread = (
    target: { readonly environmentId: string | null; readonly threadId: string },
    threadTitle: string | null,
  ) => {
    const targetEnvId = EnvironmentId.make(target.environmentId ?? String(props.environmentId));
    const targetThreadId = ThreadId.make(target.threadId);
    const own = presentations.get(targetEnvId);
    const link = links.find((candidate) => candidate.environmentId === targetEnvId);
    const how = resolveLinkedThreadOpen({
      environmentId: targetEnvId,
      viaEnvironmentId: props.environmentId,
      own: own && { connected: own.connection.phase === "connected" },
      linked: link !== undefined,
    });
    props.onClose();
    if (how === "linked" && link !== undefined) {
      parentNavigation.push("LinkedThread", {
        viaEnvironmentId: props.environmentId,
        environmentId: targetEnvId,
        threadId: targetThreadId,
        label: link.label,
        ...(threadTitle ? { title: threadTitle } : {}),
      });
      return;
    }
    if (how === "unavailable") return;
    openAppLink({
      kind: "thread",
      environmentId: targetEnvId,
      threadId: targetThreadId,
    });
  };

  return (
    <PresentedGroup presentation="formSheet" detents={[0.55, 0.92]} onDismiss={props.onClose}>
      <SingleScreenStack title={title} headerShown>
        <FileProvenanceSheetContent {...props} onOpenThread={openThread} />
      </SingleScreenStack>
    </PresentedGroup>
  );
}

function FileProvenanceSheetContent(
  props: Parameters<typeof FileProvenanceSheet>[0] & {
    readonly onOpenThread: (
      target: { readonly environmentId: string | null; readonly threadId: string },
      title: string | null,
    ) => void;
  },
) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();

  return (
    <ScrollPage
      gap={16}
      paddingTop={12}
      paddingBottom={28}
      paddingHorizontal={16}
      background={theme.sheet}
    >
      {props.entries.map((entry) => {
        const maskSeed = provenanceMaskSeed(entry);
        const sha = shortProvenanceSha(entry.commitSha);
        const spans = collectProvenanceFileSpans(entry, props.relativePath);
        const spanSummary = formatProvenanceSummarySpans(spans);
        const commitSubject =
          entry.kind === "commit"
            ? formatProvenanceDisplayText(entry.commitSubject, maskSeed)
            : null;
        const promptText = provenancePrimaryPrompt(entry);
        const lineageLabel = provenanceLineageLabel(entry);
        const sectionTitle = [sha ?? m(msg("Uncommitted turn")), spanSummary, entry.model]
          .filter(Boolean)
          .join(" · ");
        const rootTitle =
          formatProvenanceDisplayText(entry.ancestorChain[0]?.title, maskSeed) ||
          m(msg("Originating thread"));
        const rootTarget = parseProvenanceThreadTarget(
          entry.rootThreadLink,
          String(props.environmentId),
          String(entry.rootThreadId),
        );
        const hasSeparateWorker = entry.threadId !== entry.rootThreadId;
        const workerTarget = hasSeparateWorker
          ? parseProvenanceThreadTarget(
              entry.threadLink,
              String(props.environmentId),
              String(entry.threadId),
            )
          : null;
        const safeMoments = safeProvenanceMoments(entry, 3);

        return (
          <GroupedSection
            key={entry.id}
            title={sectionTitle}
            {...(lineageLabel ? { footer: lineageLabel } : {})}
            separated
          >
            {promptText ? (
              <View
                key={`${entry.id}:prompt`}
                layout={{
                  paddingLeft: rem(1),
                  paddingRight: rem(1),
                  paddingTop: rem(0.75),
                  paddingBottom: rem(0.75),
                }}
              >
                <Text fontSize={size("body")} color={theme.foreground} numberOfLines={0}>
                  {promptText}
                </Text>
              </View>
            ) : null}
            <GroupedRow
              key={`${entry.id}:root`}
              icon="bubble.left"
              title={rootTitle}
              {...(commitSubject ? { subtitle: commitSubject } : {})}
              {...(rootTarget
                ? { chevron: true, onPress: () => props.onOpenThread(rootTarget, rootTitle) }
                : {
                    accessory: (
                      <EntityMaskBadge
                        entityKey={maskSeed}
                        size="xs"
                        surfaceColor={theme.groupedCard}
                      />
                    ),
                  })}
            />
            {hasSeparateWorker ? (
              <GroupedRow
                key={`${entry.id}:worker`}
                icon="bubble.left"
                title={m(msg("Worker thread"))}
                {...(workerTarget
                  ? { chevron: true, onPress: () => props.onOpenThread(workerTarget, null) }
                  : {
                      accessory: (
                        <EntityMaskBadge
                          entityKey={`${maskSeed}:worker`}
                          size="xs"
                          surfaceColor={theme.groupedCard}
                        />
                      ),
                    })}
              />
            ) : null}
            {safeMoments.map(({ moment, safeUrl, key }) => (
              <GroupedRow
                key={key}
                icon="waveform"
                title={moment.title || m(msg("Tandem recording"))}
                {...(moment.excerpt ? { subtitle: moment.excerpt } : {})}
                detail={formatProvenanceTimestamp(moment.timestampSec)}
                chevron
                onPress={() => openUrl(safeUrl)}
              />
            ))}
          </GroupedSection>
        );
      })}
    </ScrollPage>
  );
}
