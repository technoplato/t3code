import { describe, expect, it } from "@effect/vitest";

import {
  buildTandemSegmentLink,
  createTandemRecentUtterance,
  isDuplicateTandemUtterance,
  isTandemSpeakerAllowed,
  matchCaptainThread,
  parseTandemVoiceCommand,
} from "./tandemVoiceCommands.ts";

describe("parseTandemVoiceCommand", () => {
  it("matches exact whole-line 'listen' and 'stop' commands ignoring case and punctuation", () => {
    expect(parseTandemVoiceCommand("listen")).toEqual({ kind: "listen", heard: "listen" });
    expect(parseTandemVoiceCommand("  Listen.  ")).toEqual({ kind: "listen", heard: "Listen." });
    expect(parseTandemVoiceCommand("LISTEN!")).toEqual({ kind: "listen", heard: "LISTEN!" });
    expect(parseTandemVoiceCommand("stop")).toEqual({ kind: "stop", heard: "stop" });
    expect(parseTandemVoiceCommand("Stop...")).toEqual({ kind: "stop", heard: "Stop..." });
    expect(parseTandemVoiceCommand('"Stop!"')).toEqual({ kind: "stop", heard: '"Stop!"' });
  });

  it("never false-triggers on non-whole-line speech containing 'listen' or 'stop'", () => {
    expect(parseTandemVoiceCommand("let's listen to music")).toBeNull();
    expect(parseTandemVoiceCommand("can you listen to this")).toBeNull();
    expect(parseTandemVoiceCommand("listen up everyone")).toBeNull();
    expect(parseTandemVoiceCommand("listening now")).toBeNull();
    expect(parseTandemVoiceCommand("don't stop working")).toBeNull();
    expect(parseTandemVoiceCommand("please stop that")).toBeNull();
    expect(parseTandemVoiceCommand("bus stop")).toBeNull();
    expect(parseTandemVoiceCommand("stopping the server")).toBeNull();
    expect(parseTandemVoiceCommand("okay listen")).toBeNull();
    expect(parseTandemVoiceCommand("   ")).toBeNull();
  });

  it("matches 'go to captain <name>' and 'switch to captain <name>' commands", () => {
    expect(parseTandemVoiceCommand("go to Captain Silvia")).toEqual({
      kind: "go-to-captain",
      captainQuery: "Silvia",
      heard: "go to Captain Silvia",
    });
    expect(parseTandemVoiceCommand("okay, go to um Captain Tandem.")).toEqual({
      kind: "go-to-captain",
      captainQuery: "Tandem",
      heard: "okay, go to um Captain Tandem.",
    });
    expect(parseTandemVoiceCommand("switch to captain T3")).toEqual({
      kind: "go-to-captain",
      captainQuery: "T3",
      heard: "switch to captain T3",
    });
    expect(parseTandemVoiceCommand("Go to Captain of Captains")).toEqual({
      kind: "go-to-captain",
      captainQuery: "of Captains",
      heard: "Go to Captain of Captains",
    });
  });

  it("rejects long rambling sentences that mention going to a captain", () => {
    expect(
      parseTandemVoiceCommand(
        "go to captain silvia and then check the build status and deploy it to production tonight",
      ),
    ).toBeNull();
    expect(parseTandemVoiceCommand("go to captain")).toBeNull();
  });
});

describe("isTandemSpeakerAllowed", () => {
  it("allows explicit self speakers and rejects other diarized, unlabeled, system, and replay speech", () => {
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🎩" })).toBe(true);
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🧢" })).toBe(true);
    expect(
      isTandemSpeakerAllowed(
        { kind: "segment.final", speaker: "speaker 12 (🎩?)" },
        new Set(["speaker 12 (🎩?)"]),
      ),
    ).toBe(true);
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🦊" }, new Set(["🦊"]))).toBe(
      true,
    );
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "Alice", his: true })).toBe(
      true,
    );
    expect(
      isTandemSpeakerAllowed({ kind: "segment.final", speaker: "" }, null, {
        allowUnlabeledFallback: true,
      }),
    ).toBe(true);

    // Multi-speaker fail-closed checks: blank, generic speaker N, and recording-level byHim are NOT self proof.
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "" })).toBe(false);
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "", byHim: true })).toBe(false);
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "speaker 0" })).toBe(false);
    expect(
      isTandemSpeakerAllowed(
        { kind: "segment.final", speaker: "speaker 2", byHim: true },
        new Set(["🎩"]),
      ),
    ).toBe(false);
    expect(
      isTandemSpeakerAllowed(
        { kind: "segment.final", speaker: "Mrs Rachel", byHim: true },
        new Set(["🎩"]),
      ),
    ).toBe(false);
    expect(
      isTandemSpeakerAllowed({ kind: "segment.final", speaker: "system audio: t3", his: true }),
    ).toBe(false);
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🎩", replay: true })).toBe(
      false,
    );
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🎩", byHim: false })).toBe(
      false,
    );
    expect(isTandemSpeakerAllowed({ kind: "segment.final", speaker: "🎩", his: false })).toBe(
      false,
    );
    expect(isTandemSpeakerAllowed({ kind: "segment.revised", speaker: "🎩" })).toBe(false);
    expect(
      isTandemSpeakerAllowed({ kind: "segment.revised", speaker: "🎩" }, null, {
        allowRevised: true,
      }),
    ).toBe(true);
  });
});

describe("matchCaptainThread", () => {
  const captains = [
    {
      threadId: "t-chief",
      title: "Captain of Captains",
      projectTitle: "general",
      captainKind: "chief" as const,
    },
    {
      threadId: "t-silvia",
      title: "Captain Silvia",
      projectTitle: "silvia",
      captainKind: "project" as const,
    },
    {
      threadId: "t-tandem",
      title: "Captain Tandem",
      projectTitle: "scribe",
      captainKind: "project" as const,
    },
    {
      threadId: "t-t3",
      title: "captain t3",
      projectTitle: "t3code",
      captainKind: "project" as const,
    },
  ];

  it("matches exact, phonetic, project-backed, and chief captain queries", () => {
    expect(matchCaptainThread("Silvia", captains)?.threadId).toBe("t-silvia");
    expect(matchCaptainThread("Tandem", captains)?.threadId).toBe("t-tandem");
    expect(matchCaptainThread("Scribe", captains)?.threadId).toBe("t-tandem");
    expect(matchCaptainThread("T3", captains)?.threadId).toBe("t-t3");
    expect(matchCaptainThread("T three", captains)?.threadId).toBe("t-t3");
    expect(matchCaptainThread("t3code", captains)?.threadId).toBe("t-t3");
    expect(matchCaptainThread("of captains", captains)?.threadId).toBe("t-chief");
    expect(matchCaptainThread("unknown rocket", captains)).toBeNull();
  });
});

describe("isDuplicateTandemUtterance", () => {
  it("deduplicates dual-mic echoes across live recordings within the time window", () => {
    const first = createTandemRecentUtterance({
      text: "Fix the sidebar focus state on iPad.",
      segmentId: "seg-phone-1",
      recordingId: "rec-655",
      device: "phone",
      observedAtMs: 10_000,
    });
    const echoFromMac = createTandemRecentUtterance({
      text: "fix the sidebar focus state on ipad",
      segmentId: "seg-mac-1",
      recordingId: "rec-657",
      device: "desktop",
      observedAtMs: 13_500,
    });
    const nearEchoFromMac = createTandemRecentUtterance({
      text: "Fix the sidebar focus state on iPad right",
      segmentId: "seg-mac-2",
      recordingId: "rec-657",
      device: "desktop",
      observedAtMs: 14_000,
    });
    const laterSameMic = createTandemRecentUtterance({
      text: "Fix the sidebar focus state on iPad.",
      segmentId: "seg-phone-2",
      recordingId: "rec-655",
      device: "phone",
      observedAtMs: 15_000,
    });
    const outsideWindow = createTandemRecentUtterance({
      text: "Fix the sidebar focus state on iPad.",
      segmentId: "seg-mac-3",
      recordingId: "rec-657",
      device: "desktop",
      observedAtMs: 30_000,
    });

    expect(isDuplicateTandemUtterance([first], echoFromMac)).toBe(true);
    expect(isDuplicateTandemUtterance([first], nearEchoFromMac)).toBe(true);
    expect(isDuplicateTandemUtterance([first], laterSameMic)).toBe(false);
    expect(isDuplicateTandemUtterance([first], outsideWindow)).toBe(false);
  });

  it("deduplicates identical segment IDs regardless of timing", () => {
    const first = createTandemRecentUtterance({
      text: "hello",
      segmentId: "SEG-1",
      observedAtMs: 1_000,
    });
    const dup = createTandemRecentUtterance({
      text: "hello",
      segmentId: "seg-1",
      observedAtMs: 90_000,
    });
    expect(isDuplicateTandemUtterance([first], dup)).toBe(true);
  });
});

describe("buildTandemSegmentLink", () => {
  it("formats recording + section + timestamp deep links", () => {
    expect(
      buildTandemSegmentLink({
        recordingId: "d92e9aac-701b-430f-9545-051d0a7d10aa",
        segmentId: "01a2d4ec-b506-7d5d-8e11-0516eed0894c",
        startSeconds: 23742.831,
      }),
    ).toBe(
      "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d4ec-b506-7d5d-8e11-0516eed0894c?t=23742.83",
    );
    expect(buildTandemSegmentLink({})).toBeNull();
  });
});
