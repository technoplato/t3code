import { describe, expect, it } from "vite-plus/test";

import { renderThreadShareOgSvg, type ThreadShareArtInput } from "./threadShareArt.ts";

const baseInput: ThreadShareArtInput = {
  site: "threads.example.com",
  slug: "ab12cd34ef",
  issueNumber: 7,
  title: "Gate identity, not paths, on self-hosted InstantDB",
  dek: "Public OG cards stay isolated while Cloudflare Access unlocks private transcripts.",
  pullQuote: "Gate identity, not paths, so public shares keep working forever.",
  kind: "architecture",
  palette: "cobalt-blueprint",
  motif: "constellation",
  nodes: ["InstantDB", "CF Access", "T3 Code", "OG Art"],
  projectName: "t3code",
  modelLabel: "claude-fable-5-2",
  stats: { turns: 8, messages: 21, codeBlocks: 5, highlightedOrd: 14 },
  dnaTicks: [
    { ord: 1, role: "user", kind: "text", weight: 0.4 },
    { ord: 2, role: "assistant", kind: "code", weight: 0.9, highlighted: true },
  ],
  teaserOnly: false,
  visibility: "public",
  isLive: true,
};

describe("threadShareArt", () => {
  it("renders deterministic collectible SVGs across every art template", () => {
    const first = renderThreadShareOgSvg(baseInput);
    const second = renderThreadShareOgSvg(baseInput);
    expect(first.artHash).toBe(second.artHash);
    expect(first.svg).toContain('width="1200" height="630"');
    expect(first.svg).toContain("NO. 007");
    expect(first.svg).toContain("THREADS.EXAMPLE.COM // ");
    expect(first.svg).toContain("ON AIR");
    expect(first.svg).toContain("InstantDB");

    for (const kind of [
      "code-diff",
      "architecture",
      "debugging",
      "highlighted-message",
      "essay",
    ] as const) {
      const rendered = renderThreadShareOgSvg({ ...baseInput, kind });
      expect(rendered.svg).toContain("<svg");
      expect(rendered.artHash).toMatch(/^[0-9a-f]{12}$/);
    }
  });

  it("omits transcript summary and pull-quote in teaserOnly mode", () => {
    const rendered = renderThreadShareOgSvg({
      ...baseInput,
      visibility: "cloudflare_users",
      teaserOnly: true,
      title: "Secret internal architecture title",
      pullQuote: "Confidential internal quote",
    });
    expect(rendered.svg).not.toContain("Secret internal architecture title");
    expect(rendered.svg).not.toContain("Confidential internal quote");
    expect(rendered.svg).toContain("CLOUDFLARE ACCESS");
  });
});
