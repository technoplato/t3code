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
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { EntityMaskBadge } from "../../components/ui/EntityMaskBadge";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";

export function FileProvenanceSheet(props: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly relativePath: string;
  readonly entries: ReadonlyArray<Provenance>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const openThreadLink = useOpenThreadLink(props.environmentId);

  if (!props.open) return null;

  const openThread = (
    target: { readonly environmentId: string | null; readonly threadId: string },
    title: string | null,
  ) => {
    props.onClose();
    openThreadLink(
      {
        environmentId: EnvironmentId.make(target.environmentId ?? String(props.environmentId)),
        threadId: ThreadId.make(target.threadId),
      },
      title,
    );
  };

  return (
    <Sheet open={props.open} title={gt`Why this exists`} onClose={props.onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}>
        {props.entries.map((entry) => {
          const maskSeed = provenanceMaskSeed(entry);
          const sha = shortProvenanceSha(entry.commitSha);
          const spans = collectProvenanceFileSpans(entry, props.relativePath);
          const spanSummary = formatProvenanceSummarySpans(spans);
          const commitSubject =
            entry.kind === "commit"
              ? (formatProvenanceDisplayText(entry.commitSubject, maskSeed) ?? undefined)
              : undefined;
          const promptText = provenancePrimaryPrompt(entry);
          const lineageLabel = provenanceLineageLabel(entry);
          const sectionTitle = [sha ?? gt`Uncommitted turn`, spanSummary, entry.model]
            .filter(Boolean)
            .join(" · ");
          const rootTitle =
            formatProvenanceDisplayText(entry.ancestorChain[0]?.title, maskSeed) ||
            gt`Originating thread`;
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
            <ListSection
              key={entry.id}
              title={sectionTitle}
              footer={lineageLabel ?? undefined}
              separated
            >
              {promptText ? (
                <View className="bg-grouped-card px-4 py-3">
                  <AppText textRole="body" className="text-foreground">
                    {promptText}
                  </AppText>
                </View>
              ) : null}
              {rootTarget ? (
                <ListRow
                  icon="bubble.left"
                  label={rootTitle}
                  description={commitSubject}
                  onPress={() => openThread(rootTarget, rootTitle)}
                />
              ) : (
                <View className="bg-grouped-card">
                  <ListRowLayout
                    icon="bubble.left"
                    label={rootTitle}
                    description={commitSubject}
                    accessory={<EntityMaskBadge entityKey={maskSeed} size="xs" decorative />}
                  />
                </View>
              )}
              {hasSeparateWorker ? (
                workerTarget ? (
                  <ListRow
                    icon="bubble.left"
                    label={gt`Worker thread`}
                    onPress={() => openThread(workerTarget, null)}
                  />
                ) : (
                  <View className="bg-grouped-card">
                    <ListRowLayout
                      icon="bubble.left"
                      label={gt`Worker thread`}
                      accessory={
                        <EntityMaskBadge entityKey={`${maskSeed}:worker`} size="xs" decorative />
                      }
                    />
                  </View>
                )
              ) : null}
              {safeMoments.map(({ moment, safeUrl, key }) => (
                <ListRow
                  key={key}
                  icon="waveform"
                  label={moment.title || gt`Tandem recording`}
                  description={moment.excerpt || undefined}
                  detail={formatProvenanceTimestamp(moment.timestampSec)}
                  onPress={() => {
                    void tryOpenExternalUrl(safeUrl, "external-link");
                  }}
                />
              ))}
            </ListSection>
          );
        })}
      </SheetScrollView>
    </Sheet>
  );
}
