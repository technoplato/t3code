const OG_CARD_WIDTH = 1200;
const OG_CARD_HEIGHT = 630;

export const THREAD_SHARE_ART_KINDS = [
  "code-diff",
  "architecture",
  "debugging",
  "highlighted-message",
  "essay",
] as const;
export type ThreadShareArtKind = (typeof THREAD_SHARE_ART_KINDS)[number];

export const THREAD_SHARE_ART_PALETTES = [
  "riso-cream",
  "cobalt-blueprint",
  "signal-coral",
  "terminal-amber",
  "obsidian-mint",
  "violet-press",
] as const;
export type ThreadShareArtPalette = (typeof THREAD_SHARE_ART_PALETTES)[number];

export const THREAD_SHARE_ART_MOTIFS = [
  "constellation",
  "seismograph",
  "diff-blocks",
  "typographic-poster",
  "waveform",
  "grid-study",
] as const;
export type ThreadShareArtMotif = (typeof THREAD_SHARE_ART_MOTIFS)[number];

export interface ThreadDnaTick {
  readonly ord: number;
  readonly role: "user" | "assistant" | "system";
  readonly kind: "text" | "code" | "tool" | "plan";
  /** Relative height weight in [0.18, 1.0]. */
  readonly weight: number;
  readonly highlighted?: boolean;
}

export interface ThreadShareArtStats {
  readonly turns: number;
  readonly messages: number;
  readonly codeBlocks?: number;
  readonly highlightedOrd?: number | null;
}

export interface ThreadShareArtInput {
  /** The host that serves the shared threads, printed at the foot. */
  readonly site: string;
  readonly slug: string;
  readonly issueNumber: number;
  readonly title: string;
  readonly dek: string;
  readonly pullQuote?: string | null;
  readonly kind: ThreadShareArtKind;
  readonly palette: ThreadShareArtPalette;
  readonly motif: ThreadShareArtMotif;
  readonly nodes?: ReadonlyArray<string>;
  readonly projectName?: string | null;
  readonly modelLabel?: string | null;
  readonly stats: ThreadShareArtStats;
  readonly dnaTicks: ReadonlyArray<ThreadDnaTick>;
  readonly teaserOnly: boolean;
  readonly visibility: "public" | "cloudflare_users" | "private";
  readonly isLive?: boolean;
}

interface PaletteSpec {
  readonly bg: string;
  readonly paper: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly accent2: string;
  readonly border: string;
  readonly badgeBg: string;
  readonly badgeInk: string;
  readonly grid: string;
}

const PALETTES: Record<ThreadShareArtPalette, PaletteSpec> = {
  "riso-cream": {
    bg: "#F5F0E6",
    paper: "#ECE4D4",
    ink: "#161513",
    muted: "#5C564C",
    accent: "#E04428",
    accent2: "#1D4ED8",
    border: "#D2C7B3",
    badgeBg: "#161513",
    badgeInk: "#F5F0E6",
    grid: "#DDD3C0",
  },
  "cobalt-blueprint": {
    bg: "#0B1D3A",
    paper: "#10274D",
    ink: "#F1F6FF",
    muted: "#95B0D9",
    accent: "#38BDF8",
    accent2: "#FBBF24",
    border: "#1E3A68",
    badgeBg: "#38BDF8",
    badgeInk: "#071428",
    grid: "#17335E",
  },
  "signal-coral": {
    bg: "#171316",
    paper: "#211B20",
    ink: "#FAF6F2",
    muted: "#B4A6AE",
    accent: "#FF5E4D",
    accent2: "#FACC15",
    border: "#362C34",
    badgeBg: "#FF5E4D",
    badgeInk: "#171316",
    grid: "#2B222A",
  },
  "terminal-amber": {
    bg: "#12110E",
    paper: "#1C1A14",
    ink: "#F8F1DE",
    muted: "#A69B80",
    accent: "#F59E0B",
    accent2: "#34D399",
    border: "#312C20",
    badgeBg: "#F59E0B",
    badgeInk: "#12110E",
    grid: "#252117",
  },
  "obsidian-mint": {
    bg: "#0C1211",
    paper: "#131D1B",
    ink: "#ECFAF6",
    muted: "#89ABA2",
    accent: "#2DD4BF",
    accent2: "#A78BFA",
    border: "#20332F",
    badgeBg: "#2DD4BF",
    badgeInk: "#071210",
    grid: "#182825",
  },
  "violet-press": {
    bg: "#F3EFFA",
    paper: "#E8E0F5",
    ink: "#1B1329",
    muted: "#5B4E73",
    accent: "#6D28D9",
    accent2: "#EC4899",
    border: "#D2C4EA",
    badgeBg: "#1B1329",
    badgeInk: "#F3EFFA",
    grid: "#DDD2F0",
  },
};

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hash32(seed: string, init = 0x811c9dc5): number {
  let h = init >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function contentHash12(value: string): string {
  const h1 = hash32(value, 0x811c9dc5).toString(16).padStart(8, "0");
  const h2 = hash32(`art:${value}`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${h1}${h2}`.slice(0, 12);
}

function seededPrng(seed: string): () => number {
  let state = hash32(seed) || 0x1337beef;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 10_000) / 10_000;
  };
}

function wrapText(text: string, maxCharsPerLine: number, maxLines: number): ReadonlyArray<string> {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: Array<string> = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      if (lines.length === maxLines) {
        const last = lines[maxLines - 1]!;
        lines[maxLines - 1] =
          last.length >= maxCharsPerLine
            ? `${last.slice(0, maxCharsPerLine - 1).trimEnd()}…`
            : `${last}…`;
        return lines;
      }
      current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
    } else {
      current = `${word.slice(0, maxCharsPerLine - 1)}…`;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function formatIssue(issueNumber: number): string {
  return `NO. ${String(Math.max(1, Math.floor(issueNumber))).padStart(3, "0")}`;
}

function renderBackgroundArt(
  input: ThreadShareArtInput,
  p: PaletteSpec,
  rand: () => number,
): string {
  const parts: Array<string> = [];

  // Subtle architectural / editorial grid
  for (let x = 80; x <= 1120; x += 80) {
    parts.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="630" stroke="${p.grid}" stroke-width="1" opacity="0.55"/>`,
    );
  }
  for (let y = 70; y <= 560; y += 70) {
    parts.push(
      `<line x1="0" y1="${y}" x2="1200" y2="${y}" stroke="${p.grid}" stroke-width="1" opacity="0.55"/>`,
    );
  }

  switch (input.kind) {
    case "code-diff": {
      // Oversized riso overprint +/- typography + staggered diff blocks on right side
      parts.push(
        `<rect x="760" y="92" width="356" height="404" rx="14" fill="${p.paper}" stroke="${p.border}" stroke-width="1.5"/>`,
      );
      parts.push(
        `<text x="790" y="295" font-family="Menlo, Monaco, Courier New, monospace" font-size="220" font-weight="700" fill="${p.accent}" opacity="0.16">+</text>`,
        `<text x="955" y="445" font-family="Menlo, Monaco, Courier New, monospace" font-size="220" font-weight="700" fill="${p.accent2}" opacity="0.18">−</text>`,
      );
      for (let i = 0; i < 11; i++) {
        const y = 128 + i * 31;
        const w = 110 + Math.round(rand() * 195);
        const isAdd = i % 3 === 1 || i % 5 === 0;
        const isDel = i % 4 === 2;
        const fill = isAdd ? p.accent : isDel ? p.accent2 : p.muted;
        const op = isAdd || isDel ? 0.85 : 0.24;
        const glyph = isAdd ? "+" : isDel ? "-" : " ";
        parts.push(
          `<text x="782" y="${y + 13}" font-family="Menlo, monospace" font-size="14" font-weight="700" fill="${fill}" opacity="${op}">${glyph}</text>`,
          `<rect x="802" y="${y}" width="${w}" height="15" rx="4" fill="${fill}" opacity="${op * 0.82}"/>`,
        );
      }
      // Angled rubber-stamp hunk badge
      parts.push(
        `<g transform="translate(972 132) rotate(9)">`,
        `<rect x="-82" y="-22" width="164" height="44" rx="8" fill="none" stroke="${p.accent}" stroke-width="3" opacity="0.9"/>`,
        `<text x="0" y="7" text-anchor="middle" font-family="Menlo, monospace" font-size="16" font-weight="700" letter-spacing="2" fill="${p.accent}">@@ DIFF @@</text>`,
        `</g>`,
      );
      break;
    }

    case "architecture": {
      // Swiss-poster constellation graph using extracted real topic nodes
      const nodeLabels = (
        input.nodes && input.nodes.length >= 3
          ? input.nodes.slice(0, 6)
          : ["InstantDB", "T3 Code", "Deep Link", "OG Art", "CF Access"]
      ).map((n) => n.slice(0, 16));
      const cx = 935;
      const cy = 290;
      const coords = nodeLabels.map((label, idx) => {
        const angle = (idx / nodeLabels.length) * Math.PI * 2 - Math.PI / 3 + (rand() - 0.5) * 0.25;
        const radius = idx === 0 ? 34 : 118 + rand() * 38;
        return {
          label,
          x: Math.round(cx + Math.cos(angle) * radius),
          y: Math.round(cy + Math.sin(angle) * radius),
        };
      });
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="168" fill="none" stroke="${p.border}" stroke-width="1.2" stroke-dasharray="5 7"/>`,
        `<circle cx="${cx}" cy="${cy}" r="96" fill="none" stroke="${p.border}" stroke-width="1"/>`,
      );
      for (let i = 0; i < coords.length; i++) {
        for (let j = i + 1; j < coords.length; j++) {
          if (i === 0 || (i + j) % 2 === 0) {
            const a = coords[i]!;
            const b = coords[j]!;
            const mx = Math.round((a.x + b.x) / 2 + (rand() - 0.5) * 28);
            const my = Math.round((a.y + b.y) / 2 + (rand() - 0.5) * 28);
            parts.push(
              `<path d="M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}" fill="none" stroke="${i === 0 ? p.accent : p.accent2}" stroke-width="${i === 0 ? 2.2 : 1.4}" opacity="0.65"/>`,
            );
          }
        }
      }
      for (let i = 0; i < coords.length; i++) {
        const node = coords[i]!;
        const r = i === 0 ? 11 : 7;
        parts.push(
          `<circle cx="${node.x}" cy="${node.y}" r="${r + 6}" fill="${i === 0 ? p.accent : p.accent2}" opacity="0.18"/>`,
          `<circle cx="${node.x}" cy="${node.y}" r="${r}" fill="${i === 0 ? p.accent : p.accent2}"/>`,
          `<text x="${node.x}" y="${node.y + r + 18}" text-anchor="middle" font-family="Menlo, monospace" font-size="12" font-weight="700" fill="${p.ink}" opacity="0.88">${escapeXml(node.label)}</text>`,
        );
      }
      break;
    }

    case "debugging": {
      // Case-file dossier + procedural seismograph trace from DNA tick weights + SOLVED stamp
      parts.push(
        `<rect x="752" y="96" width="364" height="392" rx="12" fill="${p.paper}" stroke="${p.border}" stroke-width="1.5"/>`,
        `<text x="778" y="132" font-family="Menlo, monospace" font-size="12" font-weight="700" letter-spacing="2" fill="${p.muted}">TRACE PROFILE // SEISMOGRAPH</text>`,
      );
      const pts: Array<string> = [];
      const sampleCount = 34;
      for (let i = 0; i < sampleCount; i++) {
        const x = 776 + i * 9.6;
        const tick = input.dnaTicks[i % Math.max(1, input.dnaTicks.length)];
        const amp = tick ? tick.weight * 85 : 20 + rand() * 70;
        const sign = i % 2 === 0 ? -1 : 1;
        const spike = i === 22 ? 1.35 : 1;
        const y = 290 + sign * amp * spike * (0.45 + rand() * 0.55);
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      parts.push(
        `<line x1="776" y1="290" x2="1096" y2="290" stroke="${p.border}" stroke-width="1" stroke-dasharray="4 4"/>`,
        `<polyline points="${pts.join(" ")}" fill="none" stroke="${p.accent}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`,
        `<g transform="translate(996 426) rotate(-11)">`,
        `<rect x="-78" y="-22" width="156" height="44" rx="6" fill="none" stroke="${p.accent2}" stroke-width="3.2"/>`,
        `<text x="0" y="7" text-anchor="middle" font-family="Menlo, monospace" font-size="18" font-weight="700" letter-spacing="3" fill="${p.accent2}">SOLVED</text>`,
        `</g>`,
      );
      break;
    }

    case "highlighted-message": {
      // Oversized editorial magazine quotation ornament + framed accent bands
      parts.push(
        `<circle cx="965" cy="240" r="175" fill="${p.accent}" opacity="0.11"/>`,
        `<circle cx="1015" cy="340" r="115" fill="${p.accent2}" opacity="0.12"/>`,
        `<text x="860" y="340" font-family="Georgia, Times New Roman, serif" font-size="340" font-weight="700" fill="${p.accent}" opacity="0.22">“</text>`,
      );
      if (input.stats.highlightedOrd !== null && input.stats.highlightedOrd !== undefined) {
        parts.push(
          `<g transform="translate(946 130)">`,
          `<rect x="0" y="0" width="166" height="38" rx="19" fill="${p.accent}"/>`,
          `<text x="83" y="24" text-anchor="middle" font-family="Menlo, monospace" font-size="14" font-weight="700" letter-spacing="1.5" fill="${p.badgeInk}">ANCHOR #${input.stats.highlightedOrd}</text>`,
          `</g>`,
        );
      }
      break;
    }

    case "essay":
    default: {
      // Seeded Swiss risograph halftone dot matrix + geometric overlap
      parts.push(
        `<circle cx="962" cy="256" r="142" fill="${p.accent}" opacity="0.16"/>`,
        `<rect x="835" y="218" width="236" height="236" rx="22" transform="rotate(14 953 336)" fill="none" stroke="${p.accent2}" stroke-width="2.5" opacity="0.55"/>`,
      );
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 10; col++) {
          const x = 805 + col * 32;
          const y = 128 + row * 34;
          const dist = Math.hypot(x - 950, y - 280);
          const radius = Math.max(1.5, 7.5 - dist / 34 + (rand() - 0.5) * 1.6);
          const fill = (row + col) % 3 === 0 ? p.accent : p.accent2;
          parts.push(
            `<circle cx="${x}" cy="${y}" r="${radius.toFixed(1)}" fill="${fill}" opacity="${(0.18 + Math.max(0, 0.55 - dist / 340)).toFixed(2)}"/>`,
          );
        }
      }
      break;
    }
  }

  return parts.join("\n");
}

function renderDnaStrip(ticks: ReadonlyArray<ThreadDnaTick>, p: PaletteSpec): string {
  const stripX = 80;
  const stripW = 1040;
  const baseY = 564;
  const maxH = 34;
  const normalized: ReadonlyArray<ThreadDnaTick> =
    ticks.length > 0
      ? ticks.slice(0, 88)
      : Array.from({ length: 24 }, (_, idx) => ({
          ord: idx + 1,
          role: idx % 2 === 0 ? "user" : "assistant",
          kind: idx % 5 === 0 ? "code" : "text",
          weight: 0.35 + ((idx * 37) % 60) / 100,
        }));

  const count = normalized.length;
  const gap = count > 48 ? 3 : 5;
  const barW = Math.max(4, Math.min(14, (stripW - gap * (count - 1)) / count));
  const totalW = count * barW + Math.max(0, count - 1) * gap;
  const startX = stripX + Math.max(0, Math.round((stripW - totalW) / 2));

  const parts: Array<string> = [
    `<line x1="${stripX}" y1="${baseY + 8}" x2="${stripX + stripW}" y2="${baseY + 8}" stroke="${p.border}" stroke-width="1"/>`,
  ];

  for (let i = 0; i < count; i++) {
    const tick = normalized[i]!;
    const x = startX + i * (barW + gap);
    const h = Math.max(7, Math.round(Math.min(1, Math.max(0.18, tick.weight)) * maxH));
    const y = baseY - h;
    const color = tick.highlighted
      ? p.accent
      : tick.kind === "code"
        ? p.accent2
        : tick.role === "user"
          ? p.ink
          : p.muted;
    const opacity = tick.highlighted ? 1 : tick.role === "user" ? 0.8 : 0.45;
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${y}" width="${barW.toFixed(1)}" height="${h}" rx="${Math.min(3, barW / 2).toFixed(1)}" fill="${color}" opacity="${opacity}"/>`,
    );
    if (tick.highlighted) {
      const cx = x + barW / 2;
      parts.push(
        `<polygon points="${cx.toFixed(1)},${baseY + 13} ${(cx - 5).toFixed(1)},${baseY + 21} ${(cx + 5).toFixed(1)},${baseY + 21}" fill="${p.accent}"/>`,
      );
    }
  }

  return parts.join("\n");
}

/**
 * Deterministically renders a 1200x630 collectible editorial SVG card for a shared T3 thread or
 * message, plus its immutable content hash (`artHash`).
 */
export function renderThreadShareOgSvg(input: ThreadShareArtInput): {
  readonly svg: string;
  readonly artHash: string;
} {
  const palette = PALETTES[input.palette] ?? PALETTES["riso-cream"];
  const rand = seededPrng(`${input.slug}:${input.kind}:${input.palette}:${input.issueNumber}`);

  const safeTitle = input.teaserOnly
    ? input.projectName
      ? `${input.projectName}: Private Thread`
      : "Shared T3 Code Thread"
    : input.title;

  const safeDek = input.teaserOnly
    ? input.visibility === "cloudflare_users"
      ? "Protected via Cloudflare Access. Sign in with an approved email to read the full conversation."
      : "Private thread shared from self-hosted T3 Code."
    : input.dek;

  const safeQuote = input.teaserOnly ? "" : (input.pullQuote ?? "").trim();

  const titleLines = wrapText(safeTitle, 27, 3);
  const dekLines = wrapText(safeDek, 54, 2);
  const quoteLines = safeQuote ? wrapText(`“${safeQuote}”`, 46, 3) : [];

  const issueLabel = formatIssue(input.issueNumber);
  const projectPill = (input.projectName ?? "T3 CODE").toUpperCase().slice(0, 22);
  const modelPill = (input.modelLabel ?? "SELF-HOSTED").toUpperCase().slice(0, 22);
  const visLabel =
    input.visibility === "public"
      ? input.isLive
        ? "ON AIR · PUBLIC"
        : "PUBLIC THREAD"
      : input.visibility === "cloudflare_users"
        ? "CLOUDFLARE ACCESS"
        : "PRIVATE LINK";

  const statsLabel = [
    `${Math.max(1, input.stats.turns)} ${input.stats.turns === 1 ? "TURN" : "TURNS"}`,
    `${Math.max(1, input.stats.messages)} ${input.stats.messages === 1 ? "MSG" : "MSGS"}`,
    input.stats.codeBlocks && input.stats.codeBlocks > 0 ? `${input.stats.codeBlocks} CODE` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const titleStartY = 178;
  const titleLineHeight = 56;
  const afterTitleY = titleStartY + titleLines.length * titleLineHeight;

  const dekStartY = afterTitleY + 14;
  const quoteBoxY = dekStartY + dekLines.length * 28 + 20;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${OG_CARD_WIDTH}" height="${OG_CARD_HEIGHT}" viewBox="0 0 ${OG_CARD_WIDTH} ${OG_CARD_HEIGHT}">
  <defs>
    <filter id="grain" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="2" seed="${Math.floor(rand() * 999)}" result="noise"/>
      <feColorMatrix type="saturate" values="0" in="noise" result="gray"/>
      <feComponentTransfer in="gray" result="alphaNoise">
        <feFuncA type="linear" slope="0.045"/>
      </feComponentTransfer>
      <feBlend mode="multiply" in="SourceGraphic" in2="alphaNoise"/>
    </filter>
  </defs>

  <rect width="1200" height="630" fill="${palette.bg}"/>
  <rect x="28" y="28" width="1144" height="574" rx="20" fill="${palette.bg}" stroke="${palette.border}" stroke-width="2"/>

  ${renderBackgroundArt(input, palette, rand)}

  <!-- Top Collectible Masthead (inside 1040x500 safe area) -->
  <g>
    <rect x="80" y="64" width="110" height="32" rx="6" fill="${palette.badgeBg}"/>
    <text x="135" y="85" text-anchor="middle" font-family="Menlo, Monaco, monospace" font-size="14" font-weight="700" letter-spacing="1.5" fill="${palette.badgeInk}">${escapeXml(issueLabel)}</text>

    <rect x="202" y="64" width="${Math.min(260, 28 + projectPill.length * 9)}" height="32" rx="6" fill="${palette.paper}" stroke="${palette.border}" stroke-width="1.2"/>
    <text x="216" y="85" font-family="Menlo, Monaco, monospace" font-size="13" font-weight="700" letter-spacing="1.2" fill="${palette.ink}">${escapeXml(projectPill)}</text>

    <text x="1120" y="85" text-anchor="end" font-family="Menlo, Monaco, monospace" font-size="13" font-weight="700" letter-spacing="1.4" fill="${palette.accent}">${escapeXml(visLabel)}</text>
  </g>

  <!-- Main Editorial Headline -->
  <g>
    ${titleLines
      .map(
        (line, idx) =>
          `<text x="80" y="${titleStartY + idx * titleLineHeight}" font-family="Helvetica Neue, Arial, sans-serif" font-size="48" font-weight="800" letter-spacing="-0.8" fill="${palette.ink}">${escapeXml(line)}</text>`,
      )
      .join("\n    ")}
  </g>

  <!-- Summary Dek -->
  <g>
    ${dekLines
      .map(
        (line, idx) =>
          `<text x="80" y="${dekStartY + idx * 29}" font-family="Helvetica Neue, Arial, sans-serif" font-size="21" font-weight="400" fill="${palette.muted}">${escapeXml(line)}</text>`,
      )
      .join("\n    ")}
  </g>

  <!-- Verbatim Pull-Quote Card (when non-teaser and space permits) -->
  ${
    quoteLines.length > 0 && quoteBoxY < 430
      ? `<g>
    <rect x="80" y="${quoteBoxY}" width="636" height="${28 + quoteLines.length * 26}" rx="10" fill="${palette.paper}" stroke="${palette.border}" stroke-width="1.4"/>
    <rect x="80" y="${quoteBoxY}" width="6" height="${28 + quoteLines.length * 26}" rx="3" fill="${palette.accent}"/>
    ${quoteLines
      .map(
        (line, idx) =>
          `<text x="102" y="${quoteBoxY + 30 + idx * 25}" font-family="Georgia, Times New Roman, serif" font-style="italic" font-size="18" fill="${palette.ink}">${escapeXml(line)}</text>`,
      )
      .join("\n    ")}
  </g>`
      : ""
  }

  <!-- Signature Thread DNA Strip -->
  ${renderDnaStrip(input.dnaTicks, palette)}

  <!-- Footer Furniture -->
  <g>
    <text x="80" y="592" font-family="Menlo, Monaco, monospace" font-size="12" font-weight="700" letter-spacing="1.2" fill="${palette.muted}">${escapeXml(input.site.toUpperCase())} // ${escapeXml(modelPill)}</text>
    <text x="1120" y="592" text-anchor="end" font-family="Menlo, Monaco, monospace" font-size="12" font-weight="700" letter-spacing="1.2" fill="${palette.muted}">${escapeXml(statsLabel)}</text>
  </g>

  <!-- Subtle grain pass -->
  <rect width="1200" height="630" fill="transparent" filter="url(#grain)" opacity="0.5"/>
</svg>`;

  const artHash = contentHash12(svg);
  return { svg, artHash };
}
