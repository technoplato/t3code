import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  ThreadShareArtPalette,
  ThreadShareFeedbackResult,
  ThreadShareOgCardSummary,
  ThreadShareRecord,
  ThreadShareVisibility,
} from "@t3tools/contracts/threadShare";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LockIcon,
  MessageSquareIcon,
  RadioIcon,
  RefreshCwIcon,
  Share2Icon,
  ShieldIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  openThreadShareDialog,
  threadShareDialogAtom,
  type ThreadShareDialogRequest,
} from "./threadShareDialogState";

const PALETTE_SWATCHES = [
  { id: "riso-cream" as const, label: msg("Riso"), bg: "#F5F0E6", accent: "#E04428" },
  { id: "cobalt-blueprint" as const, label: msg("Blueprint"), bg: "#0B1D3A", accent: "#38BDF8" },
  { id: "signal-coral" as const, label: msg("Coral"), bg: "#171316", accent: "#FF5E4D" },
  { id: "terminal-amber" as const, label: msg("Amber"), bg: "#12110E", accent: "#F59E0B" },
  { id: "obsidian-mint" as const, label: msg("Mint"), bg: "#0C1211", accent: "#2DD4BF" },
  { id: "violet-press" as const, label: msg("Violet"), bg: "#F3EFFA", accent: "#6D28D9" },
] as const;

export function ThreadShareDialogHost() {
  const request = useAtomValue(threadShareDialogAtom);
  if (request === null) return null;
  return (
    <ThreadShareDialog
      key={`${request.threadRef.environmentId}:${request.threadRef.threadId}:${request.messageId ?? "thread"}:${request.initialTab ?? "share"}`}
      request={request}
      onClose={() => appAtomRegistry.set(threadShareDialogAtom, null)}
    />
  );
}

export function ThreadShareHeaderButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Share link`}
            onClick={() => openThreadShareDialog(threadRef)}
          />
        }
      >
        <Share2Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <T>Share link</T>
      </TooltipPopup>
    </Tooltip>
  );
}

export function MessageShareButton({
  threadRef,
  messageId,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: MessageId;
}) {
  const gt = useGT();
  if (!threadRef) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Share message link`}
            onClick={() => openThreadShareDialog(threadRef, messageId)}
          />
        }
      >
        <Share2Icon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Share message link</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function ThreadShareDialog({
  request,
  onClose,
}: {
  readonly request: ThreadShareDialogRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { threadRef, messageId = null } = request;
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
  const fetchFeedback = useAtomCommand(serverEnvironment.getThreadShareFeedback, {
    reportFailure: false,
  });

  const ogClipboard = useCopyToClipboard({
    target: {
      target: "share link",
      unavailableMessage: msg("Clipboard is unavailable."),
      failureMessage: msg("Failed to copy link."),
    },
  });
  const directClipboard = useCopyToClipboard({
    target: {
      target: "direct link",
      unavailableMessage: msg("Clipboard is unavailable."),
      failureMessage: msg("Failed to copy link."),
    },
  });

  const [tab, setTab] = useState<"share" | "manage">(request.initialTab ?? "share");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [share, setShare] = useState<ThreadShareRecord | null>(null);
  const [activeCard, setActiveCard] = useState<ThreadShareOgCardSummary | null>(null);
  const [allShares, setAllShares] = useState<ReadonlyArray<ThreadShareRecord>>([]);
  const [feedback, setFeedback] = useState<ThreadShareFeedbackResult | null>(null);

  const [visibility, setVisibility] = useState<ThreadShareVisibility>("public");
  const [allowedEmails, setAllowedEmails] = useState<ReadonlyArray<string>>([]);
  const [emailInput, setEmailInput] = useState("");
  const [mode, setMode] = useState<"snapshot" | "live">("snapshot");
  const [allowComments, setAllowComments] = useState(true);
  const [teaserOnly, setTeaserOnly] = useState(false);
  const [palette, setPalette] = useState<ThreadShareArtPalette | undefined>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads current share state when the dialog opens for a thread
  useEffect(() => {
    let active = true;
    void Promise.all([
      listShares({ environmentId: threadRef.environmentId, input: {} }),
      fetchFeedback({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      }),
    ]).then(([listRes, fbRes]) => {
      if (!active) return;
      if (listRes._tag === "Success") {
        setAllShares(listRes.value.shares);
        const current = listRes.value.shares.find((s) => s.threadId === threadRef.threadId) ?? null;
        setShare(current);
        if (current) {
          setVisibility(current.visibility);
          setAllowedEmails(current.allowedEmails);
          setMode(current.mode);
          setAllowComments(current.allowComments);
          setTeaserOnly(current.teaserOnly);
        }
        const card =
          (messageId
            ? listRes.value.ogCards.find(
                (c) => c.messageId === messageId && c.directUrl.includes(threadRef.threadId),
              )
            : listRes.value.ogCards.find(
                (c) => c.messageId === null && c.slug === current?.slug,
              )) ?? null;
        setActiveCard(card);
        if (card) setPalette(card.palette);
      } else if (!isAtomCommandInterrupted(listRes)) {
        const err = squashAtomCommandFailure(listRes);
        setError(err instanceof Error ? err.message : gt`Could not load shared links.`);
      }
      if (fbRes._tag === "Success") {
        setFeedback(fbRes.value);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [threadRef.environmentId, threadRef.threadId, messageId, listShares, fetchFeedback, gt]);

  const addEmail = () => {
    const clean = emailInput.trim().toLowerCase();
    if (!clean || !clean.includes("@")) return;
    if (!allowedEmails.includes(clean)) {
      setAllowedEmails([...allowedEmails, clean]);
    }
    setEmailInput("");
  };

  const handlePublishOrUpdate = async (opts?: {
    readonly regenerateArt?: boolean;
    readonly nextPalette?: ThreadShareArtPalette;
  }) => {
    setSaving(true);
    setError(null);
    const chosenPalette = opts?.nextPalette ?? palette;
    const result =
      share && !messageId && !opts?.regenerateArt && !opts?.nextPalette
        ? await updateShare({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              visibility,
              allowedEmails: [...allowedEmails],
              mode,
              allowComments,
              teaserOnly,
              ...(chosenPalette ? { palette: chosenPalette } : {}),
            },
          })
        : await publishShare({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              ...(messageId ? { messageId } : {}),
              visibility,
              allowedEmails: [...allowedEmails],
              mode,
              allowComments,
              teaserOnly,
              ...(opts?.regenerateArt ? { regenerateArt: true } : {}),
              ...(chosenPalette ? { palette: chosenPalette } : {}),
            },
          });

    if (result._tag === "Success") {
      setShare(result.value.share);
      setActiveCard(result.value.ogCard);
      setPalette(result.value.ogCard.palette);
      setAllShares((prev) => [
        result.value.share,
        ...prev.filter((item) => item.threadId !== result.value.share.threadId),
      ]);
    } else if (!isAtomCommandInterrupted(result)) {
      const err = squashAtomCommandFailure(result);
      setError(err instanceof Error ? err.message : gt`Failed to publish share.`);
    }
    setSaving(false);
  };

  const handleRevoke = async (targetThreadId: ScopedThreadRef["threadId"]) => {
    setSaving(true);
    setError(null);
    const res = await revokeShare({
      environmentId: threadRef.environmentId,
      input: { threadId: targetThreadId },
    });
    if (res._tag === "Success") {
      setAllShares((prev) => prev.filter((item) => item.threadId !== targetThreadId));
      if (targetThreadId === threadRef.threadId) {
        setShare(null);
        setActiveCard(null);
      }
    } else if (!isAtomCommandInterrupted(res)) {
      const err = squashAtomCommandFailure(res);
      setError(err instanceof Error ? err.message : gt`Failed to revoke share.`);
    }
    setSaving(false);
  };

  const ogUrl = activeCard?.ogUrl ?? share?.ogUrl ?? null;
  const directUrl = activeCard?.directUrl ?? share?.directUrl ?? null;
  const artUrl = activeCard?.artUrl ?? share?.artUrl ?? null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>
              {messageId ? <T>Share message link</T> : <T>Share thread link</T>}
            </DialogTitle>
            <div className="flex items-center gap-1 rounded-lg border border-border p-0.5 text-xs">
              <button
                type="button"
                className={cn(
                  "rounded-md px-2.5 py-1 font-medium transition-colors",
                  tab === "share"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setTab("share")}
              >
                <T>This thread</T>
              </button>
              <button
                type="button"
                className={cn(
                  "rounded-md px-2.5 py-1 font-medium transition-colors",
                  tab === "manage"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setTab("manage")}
              >
                {gt`All shares (${{ count: allShares.length }})`}
              </button>
            </div>
          </div>
          <DialogDescription>
            <T>
              Self-hosted on InstantDB with an always-public OG preview card and Cloudflare Access
              controls.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {tab === "manage" ? (
              <div className="space-y-2">
                {allShares.length === 0 ? (
                  <p className="py-6 text-center text-muted-foreground text-sm">
                    <T>No active shared threads.</T>
                  </p>
                ) : (
                  allShares.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
                          <span>NO. {String(item.issueNumber).padStart(3, "0")}</span>
                          <span>· {item.visibility}</span>
                          {item.mode === "live" ? (
                            <span className="font-semibold text-destructive">
                              <T>ON AIR</T>
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate font-medium text-sm">{item.title}</p>
                        <p className="truncate text-muted-foreground text-xs">{item.ogUrl}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => ogClipboard.copyToClipboard(item.ogUrl)}
                        >
                          <CopyIcon className="size-3" />
                        </Button>
                        <Button
                          size="xs"
                          variant="destructive"
                          disabled={saving}
                          onClick={() => void handleRevoke(item.threadId)}
                        >
                          <Trash2Icon className="size-3" />
                          <T>Revoke</T>
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <>
                {/* Visibility selector */}
                <div className="space-y-2">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Access</T>
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: "public", label: gt`Public`, icon: GlobeIcon },
                        { id: "cloudflare_users", label: gt`Cloudflare users`, icon: ShieldIcon },
                        { id: "private", label: gt`Private`, icon: LockIcon },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const selected = visibility === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setVisibility(opt.id);
                            setTeaserOnly(opt.id !== "public");
                          }}
                          className={cn(
                            "flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                            selected
                              ? "border-foreground bg-foreground text-background"
                              : "border-border bg-background text-foreground hover:bg-muted/50",
                          )}
                        >
                          <Icon className="size-3.5" />
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cloudflare Access allowed emails */}
                {visibility === "cloudflare_users" ? (
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>Allowed Cloudflare Access emails</T>
                    </span>
                    <div className="flex items-center gap-2">
                      <Input
                        type="email"
                        placeholder="friend@domain.com"
                        value={emailInput}
                        onChange={(e) => setEmailInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addEmail();
                          }
                        }}
                      />
                      <Button type="button" size="sm" variant="outline" onClick={addEmail}>
                        <T>Add</T>
                      </Button>
                    </div>
                    {allowedEmails.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {allowedEmails.map((email) => (
                          <span
                            key={email}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs"
                          >
                            {email}
                            <button
                              type="button"
                              aria-label={gt`Remove ${{ email }}`}
                              onClick={() =>
                                setAllowedEmails(allowedEmails.filter((item) => item !== email))
                              }
                            >
                              <XIcon className="size-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Smart toggles */}
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={mode === "live"}
                      onChange={(e) => setMode(e.target.checked ? "live" : "snapshot")}
                    />
                    <RadioIcon className="size-3.5 text-destructive" />
                    <T>On Air (live sync)</T>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={allowComments}
                      onChange={(e) => setAllowComments(e.target.checked)}
                    />
                    <MessageSquareIcon className="size-3.5" />
                    <T>Comments & reactions</T>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={teaserOnly}
                      onChange={(e) => setTeaserOnly(e.target.checked)}
                    />
                    <T>Teaser-only OG card</T>
                  </label>
                </div>

                {/* Art palette swatches */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-muted-foreground text-xs">
                    <T>OG Art</T>
                  </span>
                  {PALETTE_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.id}
                      type="button"
                      onClick={() => {
                        setPalette(swatch.id);
                        if (share) {
                          void handlePublishOrUpdate({ nextPalette: swatch.id });
                        }
                      }}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                        palette === swatch.id ? "border-foreground font-semibold" : "border-border",
                      )}
                    >
                      <span
                        className="size-2.5 rounded-full border border-border"
                        style={{ background: swatch.accent }}
                      />
                      {m(swatch.label)}
                    </button>
                  ))}
                </div>

                {/* Live OG art preview + links */}
                {artUrl && ogUrl && directUrl ? (
                  <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3">
                    <div className="overflow-hidden rounded-lg border border-border">
                      <img
                        src={artUrl}
                        alt={activeCard?.title ?? share?.title ?? gt`Share preview card`}
                        className="block aspect-[1200/630] w-full object-cover"
                      />
                    </div>
                    <div className="space-y-2">
                      <div className="space-y-1">
                        <span className="font-mono text-2xs uppercase text-muted-foreground">
                          <T>Public OG Link (always public unfurl + redirect)</T>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Input readOnly value={ogUrl} onFocus={(e) => e.currentTarget.select()} />
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => ogClipboard.copyToClipboard(ogUrl)}
                          >
                            {ogClipboard.isCopied ? (
                              <CheckIcon className="size-3.5" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                          </Button>
                          <a
                            href={`${ogUrl}?stay=1`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex size-8 items-center justify-center rounded-md border border-border hover:bg-muted"
                          >
                            <ExternalLinkIcon className="size-3.5" />
                          </a>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="font-mono text-2xs uppercase text-muted-foreground">
                          {messageId ? <T>Direct Message Link</T> : <T>Direct Thread Link</T>}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Input
                            readOnly
                            value={directUrl}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => directClipboard.copyToClipboard(directUrl)}
                          >
                            {directClipboard.isCopied ? (
                              <CheckIcon className="size-3.5" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                          </Button>
                          <a
                            href={directUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex size-8 items-center justify-center rounded-md border border-border hover:bg-muted"
                          >
                            <ExternalLinkIcon className="size-3.5" />
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Viewer feedback & seen-up-to read cursors */}
                {feedback && (feedback.comments.length > 0 || feedback.cursors.length > 0) ? (
                  <div className="space-y-2 rounded-lg border border-border p-3 text-xs">
                    <div className="font-semibold text-muted-foreground uppercase font-mono">
                      <T>Viewer Activity</T>
                    </div>
                    {feedback.cursors.map((cursor) => (
                      <div key={cursor.email} className="text-muted-foreground">
                        {cursor.email} · {gt`read to #${{ ord: cursor.lastOrd }}`}
                      </div>
                    ))}
                    {feedback.comments.map((comment) => (
                      <div
                        key={comment.id}
                        className="rounded-md bg-muted/50 px-2.5 py-1.5 text-foreground"
                      >
                        <span className="font-semibold">
                          {comment.authorName || comment.authorEmail}:{" "}
                        </span>
                        {comment.body}
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            )}

            {error ? (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter className="flex items-center justify-between">
          {tab === "share" && share ? (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => void handlePublishOrUpdate({ regenerateArt: true })}
              >
                <RefreshCwIcon className="size-3.5" />
                <T>Regenerate AI art</T>
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={saving}
                onClick={() => void handleRevoke(threadRef.threadId)}
              >
                <Trash2Icon className="size-3.5" />
                <T>Revoke</T>
              </Button>
            </div>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
              <T>Close</T>
            </Button>
            {tab === "share" ? (
              <Button
                size="sm"
                disabled={saving || loading}
                onClick={() => void handlePublishOrUpdate()}
              >
                <Share2Icon className="size-3.5" />
                {saving
                  ? gt`Generating OG art…`
                  : share && (!messageId || activeCard)
                    ? gt`Save & update`
                    : messageId
                      ? gt`Create message OG link`
                      : gt`Create OG link`}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
