import {
  collectProvenanceFileSpans,
  formatProvenanceSummarySpans,
  formatProvenanceTimestamp,
  parseProvenanceThreadTarget,
  provenanceLineageLabel,
  provenancePrimaryPrompt,
  shortProvenanceSha,
} from "@t3tools/client-runtime/provenance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Provenance } from "@t3tools/contracts/provenance";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

export function FileProvenanceSheet(props: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly relativePath: string;
  readonly entries: ReadonlyArray<Provenance>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();

  if (!props.open) return null;

  const openThread = (link: string, fallbackThreadId: string) => {
    const target = parseProvenanceThreadTarget(link, String(props.environmentId), fallbackThreadId);
    props.onClose();
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: target.environmentId ?? String(props.environmentId),
        threadId: target.threadId,
      }),
    );
  };

  return (
    <Sheet open={props.open} title={gt`Why this exists`} onClose={props.onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}>
        {props.entries.map((entry) => {
          const sha = shortProvenanceSha(entry.commitSha);
          const spans = collectProvenanceFileSpans(entry, props.relativePath);
          const spanSummary = formatProvenanceSummarySpans(spans);
          const promptText = provenancePrimaryPrompt(entry);
          const lineageLabel = provenanceLineageLabel(entry);
          const sectionTitle = [
            sha ?? gt`Uncommitted turn`,
            spanSummary,
            entry.model,
          ]
            .filter(Boolean)
            .join(" · ");
          const rootTitle = entry.ancestorChain[0]?.title || gt`Originating thread`;
          const hasSeparateWorker = entry.threadLink !== entry.rootThreadLink;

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
              <ListRow
                icon="bubble.left"
                label={rootTitle}
                description={
                  entry.kind === "commit" && entry.commitSubject ? entry.commitSubject : undefined
                }
                onPress={() => openThread(entry.rootThreadLink, String(entry.rootThreadId))}
              />
              {hasSeparateWorker ? (
                <ListRow
                  icon="bubble.left"
                  label={gt`Worker thread`}
                  onPress={() => openThread(entry.threadLink, String(entry.threadId))}
                />
              ) : null}
              {entry.tandemMoments.slice(0, 3).map((moment) => (
                <ListRow
                  key={moment.url}
                  icon="waveform"
                  label={moment.title || gt`Tandem recording`}
                  description={moment.excerpt || undefined}
                  detail={formatProvenanceTimestamp(moment.timestampSec)}
                  onPress={() => {
                    void tryOpenExternalUrl(moment.url, "file-provenance");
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
