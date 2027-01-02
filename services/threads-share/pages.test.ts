import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import {
  ENTITY_MASK_MARKER_PREFIX,
  ENTITY_MASK_MARKER_SUFFIX,
  entityEmojiMask,
  TANDEM_MASK_PUBLIC_VECTOR_KEY,
} from "../../packages/shared/src/entityEmojiMask.ts";
import { redactSharedText } from "../../packages/shared/src/threadShareRedact.ts";
import {
  renderIndexHtml,
  renderOgHtml,
  renderViewerHtml,
  type IndexSharePreview,
  type OgCardRow,
} from "./pages.ts";

describe("threads-share pages badge rendering", () => {
  it("renders overlapping .entity-mask-stack badges for real redacted secrets while leaving ordinary emojis untouched", () => {
    const apiSecret = "sk-ant-api03-syntheticSecretValue1234567890";
    const expectedMask = entityEmojiMask(apiSecret, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    });

    const markedRedacted = redactSharedText(`Rotated ${apiSecret} and Shipped 🚀🎉🔥`, {
      shareSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
      markRedacted: true,
    });

    const card: OgCardRow = {
      id: "og-1",
      slug: "slug-1",
      shareId: "share-1",
      threadId: "thread-1",
      title: markedRedacted,
      dek: "Shipped 🚀🎉🔥 cleanly",
      pullQuote: "Legacy [REDACTED] with Shipped 🚀🎉🔥",
      kind: "code-diff",
      palette: "signal-coral",
      motif: "diff-blocks",
      artHash: "abc1234",
      artSpecJson: "{}",
      statsJson: "{}",
      dnaTicksJson: "[]",
      issueNumber: 1,
      teaserOnly: false,
      createdAt: 1,
      updatedAt: 1,
    };

    const og = renderOgHtml({
      card,
      publicOrigin: "https://threads.example.com",
      stay: true,
      maskSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    });

    // Meta/title/alt stay clean plain emoji text with zero PUA markers or HTML tags.
    expect(og.html).toContain(`<title>Rotated ${expectedMask.stack} and Shipped 🚀🎉🔥`);
    expect(og.html).not.toContain(ENTITY_MASK_MARKER_PREFIX);
    expect(og.html).not.toContain(ENTITY_MASK_MARKER_SUFFIX);
    expect(og.html).not.toContain(apiSecret);
    expect(og.html).not.toMatch(/REDACTED/u);

    // Body renders real .entity-mask-stack badges with exact HMAC hue for redacted secret + legacy [REDACTED].
    expect(og.html).toContain(`--mask-hue:${expectedMask.hue};--mask-size:24px`);
    expect(og.html).toContain(
      '<span class="entity-mask-stack" role="img" aria-label="Masked item"',
    );
    expect(og.html).toContain("and Shipped 🚀🎉🔥</h1>");
    expect(og.html).toContain('<p class="dek">Shipped 🚀🎉🔥 cleanly</p>');

    // Index page preserves ordinary emojis on non-redacted cards while rendering badges on redacted ones.
    const indexCards: ReadonlyArray<IndexSharePreview> = [
      {
        slug: "slug-1",
        threadId: "thread-1",
        title: markedRedacted,
        dek: "Shipped 🚀🎉🔥",
        artHash: "abc1234",
        issueNumber: 1,
        visibility: "public",
        isLive: false,
        updatedAt: 1,
      },
      {
        slug: "slug-2",
        threadId: "thread-2",
        title: "Shipped 🚀🎉🔥",
        dek: "Launch notes 🚀🎉🔥",
        artHash: "def5678",
        issueNumber: 2,
        visibility: "public",
        isLive: false,
        updatedAt: 2,
      },
    ];
    const indexHtml = renderIndexHtml({
      cards: indexCards,
      email: null,
      isOwner: false,
      publicOrigin: "https://threads.example.com",
      maskSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    });
    expect(indexHtml.match(/class="entity-mask-stack"/gu)).toHaveLength(1);
    expect(indexHtml).toContain("Shipped 🚀🎉🔥</a></h2>");
    expect(indexHtml).toContain("<p>Launch notes 🚀🎉🔥</p>");
    expect(indexHtml).not.toContain(ENTITY_MASK_MARKER_PREFIX);

    // Viewer inline script upgrades marked secrets to badges, strips markers in code, and leaves Shipped 🚀🎉🔥 untouched.
    const viewer = renderViewerHtml({
      threadId: "thread-1",
      anchorMessageId: null,
      publicOrigin: "https://threads.example.com",
      instantAppId: "app-1",
      ogCard: card,
      maskSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
    });
    expect(viewer.html).not.toContain(ENTITY_MASK_MARKER_PREFIX);

    const scriptMatch = /<script nonce="[^"]+">([\s\S]*?)<\/script>/u.exec(viewer.html);
    expect(scriptMatch).not.toBeNull();
    const script = scriptMatch![1]!;
    const bootStart = script.indexOf("var BOOT =");
    const endIdx = script.indexOf("function buildOwnerDeepLink");
    const snippet = `${script.slice(bootStart, endIdx)}\n({ renderMarkdown, renderInline, stripMaskMarkers })`;
    const context = NodeVM.createContext({
      window: { location: { search: "" }, clearTimeout() {}, setTimeout() {} },
      document: { getElementById: () => null },
      URLSearchParams,
    });
    const { renderMarkdown, renderInline } = NodeVM.runInContext(snippet, context) as {
      renderMarkdown: (md: string) => string;
      renderInline: (text: string) => string;
      stripMaskMarkers: (text: string) => string;
    };

    const literalProse = renderInline("Shipped 🚀🎉🔥");
    expect(literalProse).toBe("Shipped 🚀🎉🔥");
    expect(literalProse).not.toContain("entity-mask-stack");
    expect(literalProse).not.toContain("Masked item");

    const mixedMd = renderMarkdown(
      `${markedRedacted}\n\n\`\`\`sh\nTOKEN=${markedRedacted}\n\`\`\`\n\n<img src=x onerror=alert(1)>`,
    );
    expect(mixedMd.match(/class="entity-mask-stack"/gu)).toHaveLength(1);
    expect(mixedMd).toContain(`--mask-hue:${expectedMask.hue};--mask-size:20px`);
    expect(mixedMd).toContain("and Shipped 🚀🎉🔥");
    expect(mixedMd).toContain(
      `<code>TOKEN=Rotated ${expectedMask.stack} and Shipped 🚀🎉🔥\n</code>`,
    );
    expect(mixedMd).not.toContain(ENTITY_MASK_MARKER_PREFIX);
    expect(mixedMd).not.toContain("<img");
  });
});
