import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadShareOgCardSummary,
  ThreadShareRecord,
  ThreadShareVisibility,
} from "@t3tools/contracts/threadShare";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  Share,
  Switch,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type ThreadShareTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId?: MessageId;
};

const TITLE_THREAD = msg("Share link");
const TITLE_MESSAGE = msg("Share message");

export function ThreadShareSheet({ route }: StaticScreenProps<ThreadShareTarget>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, threadId, messageId } = route.params;

  const publishShare = useAtomCommand(serverEnvironment.publishThreadShare, {
    reportFailure: false,
  });
  const listShares = useAtomCommand(serverEnvironment.listThreadShares, {
    reportFailure: false,
  });
  const updateShare = useAtomCommand(serverEnvironment.updateThreadShare, {
    reportFailure: false,
  });
  const revokeShare = useAtomCommand(serverEnvironment.revokeThreadShare, {
    reportFailure: false,
  });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState<ThreadShareRecord | null>(null);
  const [card, setCard] = useState<ThreadShareOgCardSummary | null>(null);

  const [visibility, setVisibility] = useState<ThreadShareVisibility>("public");
  const [allowedEmails, setAllowedEmails] = useState<ReadonlyArray<string>>([]);
  const [emailInput, setEmailInput] = useState("");
  const [isLive, setIsLive] = useState(false);
  const [allowComments, setAllowComments] = useState(true);
  const [teaserOnly, setTeaserOnly] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<"og" | "direct" | null>(null);

  const close = () => navigation.goBack();
  usePreventRemove(busy, () => {});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads existing remote share state when the sheet opens
  useEffect(() => {
    let active = true;
    void listShares({ environmentId, input: { threadId } }).then((res) => {
      if (!active) return;
      if (res._tag === "Success") {
        const existing = res.value.shares.find((item) => item.threadId === threadId) ?? null;
        setShare(existing);
        if (existing) {
          setVisibility(existing.visibility);
          setAllowedEmails(existing.allowedEmails);
          setIsLive(existing.mode === "live");
          setAllowComments(existing.allowComments);
          setTeaserOnly(existing.teaserOnly);
        }
        const matchedCard =
          (messageId
            ? res.value.ogCards.find((item) => item.messageId === messageId)
            : res.value.ogCards.find((item) => item.messageId === null)) ?? null;
        setCard(matchedCard);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [environmentId, threadId, messageId, listShares]);

  const addEmail = () => {
    const clean = emailInput.trim().toLowerCase();
    if (!clean || !clean.includes("@")) return;
    if (!allowedEmails.includes(clean)) {
      setAllowedEmails([...allowedEmails, clean]);
    }
    setEmailInput("");
  };

  const publishOrUpdate = async (regenerateArt = false) => {
    setBusy(true);
    setError(null);
    const res =
      share && !messageId && !regenerateArt
        ? await updateShare({
            environmentId,
            input: {
              threadId,
              visibility,
              allowedEmails: [...allowedEmails],
              mode: isLive ? "live" : "snapshot",
              allowComments,
              teaserOnly,
            },
          })
        : await publishShare({
            environmentId,
            input: {
              threadId,
              ...(messageId ? { messageId } : {}),
              visibility,
              allowedEmails: [...allowedEmails],
              mode: isLive ? "live" : "snapshot",
              allowComments,
              teaserOnly,
              ...(regenerateArt ? { regenerateArt: true } : {}),
            },
          });

    if (res._tag === "Success") {
      setShare(res.value.share);
      setCard(res.value.ogCard);
    } else if (!isAtomCommandInterrupted(res)) {
      const err = squashAtomCommandFailure(res);
      setError(err instanceof Error ? err.message : gt`Could not create link.`);
    }
    setBusy(false);
  };

  const handleRevoke = async () => {
    setBusy(true);
    setError(null);
    const res = await revokeShare({ environmentId, input: { threadId } });
    if (res._tag === "Success") {
      setShare(null);
      setCard(null);
    } else if (!isAtomCommandInterrupted(res)) {
      const err = squashAtomCommandFailure(res);
      setError(err instanceof Error ? err.message : gt`Could not revoke link.`);
    }
    setBusy(false);
  };

  const copyLink = async (url: string, target: "og" | "direct") => {
    if (await tryCopyTextWithHaptic(url, { target: "share link" })) {
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget(null), 1500);
    }
  };

  const shareNative = (url: string) => {
    Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(() => {
      Dialog.alert(gt`Could not share link`, gt`Copy it instead.`);
    });
  };

  const ogUrl = card?.ogUrl ?? share?.ogUrl ?? null;
  const directUrl = card?.directUrl ?? share?.directUrl ?? null;
  const artUrl = card?.artUrl ?? share?.artUrl ?? null;
  const titleText = m(messageId ? TITLE_MESSAGE : TITLE_THREAD);

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
    >
      <Text className="text-sm text-foreground-secondary">
        <T>
          Self-hosted on InstantDB with an always-public OG preview card and Cloudflare Access
          controls.
        </T>
      </Text>

      {/* Visibility segmented row */}
      <View className="flex-row gap-2">
        {(
          [
            { id: "public", label: gt`Public` },
            { id: "cloudflare_users", label: gt`Cloudflare` },
            { id: "private", label: gt`Private` },
          ] as const
        ).map((item) => {
          const active = visibility === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => {
                setVisibility(item.id);
                setTeaserOnly(item.id !== "public");
              }}
              className={`flex-1 items-center rounded-xl border py-2.5 ${
                active ? "border-foreground bg-foreground" : "border-border bg-card"
              }`}
            >
              <Text
                className={`text-xs font-t3-semibold ${
                  active ? "text-background" : "text-foreground"
                }`}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Cloudflare Access email allowlist */}
      {visibility === "cloudflare_users" ? (
        <View className="gap-2 rounded-2xl border border-border bg-card p-3.5">
          <Text className="text-xs font-t3-medium text-foreground-secondary">
            <T>Allowed Cloudflare Access emails</T>
          </Text>
          <View className="flex-row items-center gap-2">
            <TextInput
              value={emailInput}
              onChangeText={setEmailInput}
              placeholder="friend@domain.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              returnKeyType="done"
              onSubmitEditing={addEmail}
              className="flex-1 rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
            />
            <Button label={gt`Add`} onPress={addEmail} />
          </View>
          {allowedEmails.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5 pt-1">
              {allowedEmails.map((email) => (
                <Pressable
                  key={email}
                  onPress={() => setAllowedEmails(allowedEmails.filter((e) => e !== email))}
                  className="flex-row items-center gap-1 rounded-full border border-border bg-input px-2.5 py-1"
                >
                  <Text className="text-xs text-foreground">{email}</Text>
                  <SymbolView name="xmark" size={10} tintColorClassName="accent-foreground-muted" />
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Toggles */}
      <View className="gap-3 rounded-2xl border border-border bg-card px-4 py-3">
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-foreground">
            <T>On Air (live sync)</T>
          </Text>
          <Switch value={isLive} onValueChange={setIsLive} />
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-foreground">
            <T>Comments & reactions</T>
          </Text>
          <Switch value={allowComments} onValueChange={setAllowComments} />
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-foreground">
            <T>Teaser-only OG card</T>
          </Text>
          <Switch value={teaserOnly} onValueChange={setTeaserOnly} />
        </View>
      </View>

      {/* OG Art Preview + Links */}
      {artUrl && ogUrl && directUrl ? (
        <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
          <Image
            source={{ uri: artUrl }}
            className="w-full rounded-xl bg-input"
            style={{ aspectRatio: 1200 / 630 }}
            resizeMode="cover"
          />
          <View className="gap-1">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>Public OG Link</T>
            </Text>
            <Text selectable numberOfLines={2} className="text-xs text-foreground">
              {ogUrl}
            </Text>
          </View>
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={copiedTarget === "og" ? gt`Copied` : gt`Copy OG`}
                icon={copiedTarget === "og" ? "checkmark" : "doc.on.doc"}
                fullWidth
                onPress={() => void copyLink(ogUrl, "og")}
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Share`}
                icon="square.and.arrow.up"
                tone="primary"
                fullWidth
                onPress={() => shareNative(ogUrl)}
              />
            </View>
          </View>
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={copiedTarget === "direct" ? gt`Copied` : gt`Copy /t3 link`}
                icon="link"
                fullWidth
                onPress={() => void copyLink(directUrl, "direct")}
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`New art`}
                icon="arrow.clockwise"
                fullWidth
                disabled={busy}
                onPress={() => void publishOrUpdate(true)}
              />
            </View>
          </View>
        </View>
      ) : null}

      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}

      <Button
        label={
          busy
            ? gt`Generating OG art…`
            : share && (!messageId || card)
              ? gt`Save & update link`
              : messageId
                ? gt`Create message OG link`
                : gt`Create OG link`
        }
        tone="primary"
        fullWidth
        loading={busy}
        disabled={loading || busy}
        onPress={() => void publishOrUpdate(false)}
      />

      {share ? (
        <Button
          label={gt`Revoke link`}
          icon="trash"
          fullWidth
          disabled={busy}
          onPress={() => void handleRevoke()}
        />
      ) : null}
    </ScrollView>
  );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader
          presentation="native"
          title={titleText}
          onClose={close}
          dismissDisabled={busy}
        />
        {content}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={titleText} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
