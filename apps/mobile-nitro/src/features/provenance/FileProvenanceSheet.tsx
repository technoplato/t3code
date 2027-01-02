import {
  collectProvenanceFileSpans,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenancePrimaryPrompt,
  shortProvenanceSha,
} from "@t3tools/client-runtime/provenance";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Provenance } from "@t3tools/contracts/provenance";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { SingleScreenStack } from "../../navigation/createSheetSplitNavigator.tsx";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { openUrl } from "../../platform/native.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

export function FileProvenanceSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly relativePath: string;
  readonly entries: ReadonlyArray<Provenance>;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const title = m(msg("Why this exists"));

  return (
    <PresentedGroup presentation="formSheet" detents={[0.55, 0.92]} onDismiss={props.onClose}>
      <SingleScreenStack title={title} headerShown>
        <FileProvenanceSheetContent {...props} />
      </SingleScreenStack>
    </PresentedGroup>
  );
}

function FileProvenanceSheetContent(props: Parameters<typeof FileProvenanceSheet>[0]) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();

  const openThread = (link: string, fallbackThreadId: string) => {
    const target = parseProvenanceThreadTarget(link, String(props.environmentId), fallbackThreadId);
    props.onClose();
    openAppLink({
      kind: "thread",
      environmentId: EnvironmentId.make(target.environmentId ?? String(props.environmentId)),
      threadId: ThreadId.make(target.threadId),
    });
  };

  return (
    <ScrollPage
      gap={16}
      paddingTop={12}
      paddingBottom={28}
      paddingHorizontal={16}
      background={theme.sheet}
    >
      {props.entries.map((entry) => {
        const sha = shortProvenanceSha(entry.commitSha);
        const spans = collectProvenanceFileSpans(entry, props.relativePath);
        const spanSummary = formatProvenanceSummarySpans(spans);
        const promptText = provenancePrimaryPrompt(entry);
        const lineageLabel = provenanceLineageLabel(entry);
        const sectionTitle = [
          sha ?? m(msg("Uncommitted turn")),
          spanSummary,
          entry.model,
        ]
          .filter(Boolean)
          .join(" · ");
        const rootTitle = entry.ancestorChain[0]?.title || m(msg("Originating thread"));
        const hasSeparateWorker = entry.threadLink !== entry.rootThreadLink;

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
              {...(entry.kind === "commit" && entry.commitSubject
                ? { subtitle: entry.commitSubject }
                : {})}
              chevron
              onPress={() => openThread(entry.rootThreadLink, String(entry.rootThreadId))}
            />
            {hasSeparateWorker ? (
              <GroupedRow
                key={`${entry.id}:worker`}
                icon="bubble.left"
                title={m(msg("Worker thread"))}
                chevron
                onPress={() => openThread(entry.threadLink, String(entry.threadId))}
              />
            ) : null}
            {entry.tandemMoments.slice(0, 3).map((moment) => (
              <GroupedRow
                key={moment.url}
                icon="waveform"
                title={moment.title || m(msg("Tandem recording"))}
                {...(moment.excerpt ? { subtitle: moment.excerpt } : {})}
                detail={formatProvenanceTimestamp(moment.timestampSec)}
                chevron
                onPress={() => openUrl(moment.url)}
              />
            ))}
          </GroupedSection>
        );
      })}
    </ScrollPage>
  );
}
