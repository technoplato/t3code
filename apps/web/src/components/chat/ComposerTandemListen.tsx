import type { TandemListenThreadViewState } from "@t3tools/client-runtime/tandem-listen";
import { msg, part, plural, useGT } from "gt-react";
import { RadioIcon } from "lucide-react";
import type { PointerEvent } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { StopGlyph } from "./ComposerSpeechButton";

const keepFocus = (event: PointerEvent) => event.preventDefault();

export function ComposerTandemListenButton(props: {
  readonly state: TandemListenThreadViewState;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly shortcutLabel: string | null;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  if (!props.state.visible) return null;

  const active = props.state.listeningHere;
  const label = active ? gt`Stop Tandem Listen` : gt`Listen with Tandem`;
  const tooltipDetail = active
    ? props.state.autoSend
      ? gt`Stops listening and sends your spoken lines`
      : gt`Stops listening and puts your spoken lines in the draft`
    : gt`Capture live Tandem speech without opening the microphone`;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-pill"
          variant={active ? "secondary" : "ghost"}
          aria-label={label}
          aria-pressed={active}
          disabled={props.busy || (!active && props.disabled)}
          onPointerDown={keepFocus}
          onClick={props.onToggle}
          className="shrink-0"
        />
      }
      label={
        <>
          <div>
            {label}
            {props.shortcutLabel ? ` (${props.shortcutLabel})` : ""}
          </div>
          <div>{tooltipDetail}</div>
        </>
      }
    >
      {active ? <StopGlyph /> : <RadioIcon className="size-4" />}
    </SharedTooltipTrigger>
  );
}

export function buildTandemListenBannerItem(input: {
  readonly state: TandemListenThreadViewState;
  readonly busy: boolean;
  readonly resolve: MessageResolver;
  readonly onStopAndSend: () => void;
  readonly onStopToDraft: () => void;
  readonly onCancel: () => void;
}): ComposerBannerStackItem | null {
  const { state, busy, resolve } = input;
  if (!state.listeningHere) return null;

  const count = state.lineCount;
  const title =
    count > 0
      ? resolve(
          msg`Tandem Listen · ${plural(
            { count },
            { one: part`${{ count }} line`, other: part`${{ count }} lines` },
          )}`,
        )
      : resolve(msg("Listening to Tandem…"));

  const description =
    count === 0
      ? state.autoSend
        ? resolve(msg("Speak naturally. Say “stop” or click Send when done."))
        : resolve(msg("Speak naturally. Say “stop” or click Edit draft when done."))
      : undefined;

  return {
    id: "tandem-listen-live",
    variant: "info",
    icon: <RadioIcon className="size-4 text-primary" />,
    title,
    ...(description !== undefined ? { description } : {}),
    dismissLabel: resolve(msg("Cancel Tandem Listen")),
    ...(busy ? {} : { onDismiss: input.onCancel }),
    actions: (
      <div className="flex items-center gap-1">
        {count > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={input.onStopToDraft}
          >
            {resolve(msg("Edit draft"))}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={busy}
          onClick={count > 0 ? input.onStopAndSend : input.onStopToDraft}
        >
          {count > 0 ? resolve(msg("Stop & Send")) : resolve(msg("Stop"))}
        </Button>
      </div>
    ),
    ...(count > 0
      ? {
          children: (
            <div className="max-h-28 overflow-y-auto px-3 pb-2 text-xs leading-relaxed text-foreground/90">
              {state.lines.map((line) => (
                <p key={line.id} className="py-0.5">
                  {line.text}
                </p>
              ))}
            </div>
          ),
        }
      : {}),
  };
}
