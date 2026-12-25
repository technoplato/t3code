import type { MessageResolver } from "../i18n/messages";
import {
  agentActivityWidgetStaleAt,
  agentActivityWidgetTimeline,
  type AgentActivityWidgetSource,
} from "./agentActivityWidgetTimeline";

const RENEW_BEFORE_STALE_MS = 60_000;
const RENEW_OFF_SCREEN_MS = 60_000;

interface Published {
  readonly source: AgentActivityWidgetSource;
  /** Everything the widget draws. */
  readonly drawn: string;
  /** The moment the written rows' time to go out of date counts from. */
  readonly publishedAt: number;
  /** The last moment the app heard of the same state. */
  heardAt: number;
}

interface AgentActivityWidgetPublisherDeps {
  readonly write: (timeline: ReturnType<typeof agentActivityWidgetTimeline>) => Promise<void>;
  readonly messages: () => Promise<MessageResolver>;
  readonly isAppActive: () => boolean;
  readonly subscribeAppState: (onChange: () => void) => () => void;
}

function drawnContent(source: AgentActivityWidgetSource) {
  return JSON.stringify(source, (key, value) => (key === "updatedAt" ? undefined : value));
}

/**
 * Writes the widget when what it draws changes: each write starts the widget's own program. The
 * same state heard again only moves the moment its rows go out of date. That is written shortly
 * before the old moment, or sooner where iOS may stop the app: as it leaves the screen, and once
 * a minute while it is off screen.
 */
export function createAgentActivityWidgetPublisher(deps: AgentActivityWidgetPublisherDeps) {
  let last: Published | null = null;
  let releaseRenewal: (() => void) | null = null;

  const write = async (next: Published, resolve?: MessageResolver) => {
    releaseRenewal?.();
    last = next;
    try {
      const messages = resolve ?? (await deps.messages());
      // A newer write is already on its way.
      if (last !== next) return;
      await deps.write(agentActivityWidgetTimeline(next.source, next.publishedAt, messages));
    } catch (error) {
      if (last === next) last = null;
      throw error;
    }
  };

  const holdRenewal = (published: Published) => {
    if (releaseRenewal !== null) return;
    const staleAt = agentActivityWidgetStaleAt(published.source, published.publishedAt);
    if (staleAt === null) return;
    const renew = () => {
      write({ ...published, publishedAt: published.heardAt }).catch(() => {});
    };
    const dueAt = deps.isAppActive()
      ? staleAt - RENEW_BEFORE_STALE_MS
      : published.publishedAt + RENEW_OFF_SCREEN_MS;
    const timer = setTimeout(renew, Math.max(0, dueAt - Date.now()));
    const unsubscribe = deps.subscribeAppState(() => {
      if (!deps.isAppActive()) renew();
    });
    releaseRenewal = () => {
      clearTimeout(timer);
      unsubscribe();
      releaseRenewal = null;
    };
  };

  return {
    publish: async (source: AgentActivityWidgetSource, resolve?: MessageResolver) => {
      const now = Date.now();
      const drawn = drawnContent(source);
      if (last?.drawn !== drawn) {
        await write({ source, drawn, publishedAt: now, heardAt: now }, resolve);
        return;
      }
      last.heardAt = now;
      holdRenewal(last);
    },
    /** Re-renders the last published state for a UI language switch, keeping its stale deadline. */
    republish: async (resolve: MessageResolver) => {
      if (last !== null) await write({ ...last, publishedAt: last.heardAt }, resolve);
    },
  };
}
