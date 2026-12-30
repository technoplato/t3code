import { describe, expect, it } from "@effect/vitest";
import { CommandId, IsoDateTime, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { withMessageSenderNote } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  CHIEF_PROMOTED_PROMPT,
  PROMOTED_PROMPT,
  captainBrief,
  captainRoleNotice,
  withCaptainNote,
} from "./captain.ts";

describe("captain", () => {
  it("delivers CHIEF_PROMOTED_PROMPT for chief captains and re-delivers on kindChangedAt without changing promotedAt", () => {
    const t1 = "2026-12-29T10:00:00.000Z";
    const t2 = "2026-12-29T10:05:00.000Z";
    const t3 = "2026-12-29T10:10:00.000Z";
    const t4 = "2026-12-29T10:15:00.000Z";

    // Fresh chief promotion gets CHIEF_PROMOTED_PROMPT.
    const freshChiefBrief = captainBrief(
      {
        captain: { promotedAt: IsoDateTime.make(t1), kind: "chief" },
        captainEndedAt: null,
      },
      [],
      null,
    );
    expect(freshChiefBrief).toBe(`[T3 Code: ${CHIEF_PROMOTED_PROMPT}]`);
    expect(freshChiefBrief).toContain("exact verbatim words");
    expect(freshChiefBrief).toContain("t3_scribe_tail");

    // Once heard in the same conversation after promotedAt, stays quiet.
    expect(
      captainBrief(
        {
          captain: { promotedAt: IsoDateTime.make(t1), kind: "chief" },
          captainEndedAt: null,
        },
        [{ startedAt: DateTime.makeUnsafe(t2), sameConversation: true }],
        null,
      ),
    ).toBe("");

    // Upgrading an existing project captain to chief preserves promotedAt (t1) and stamps kindChangedAt (t3):
    // captainBrief re-delivers CHIEF_PROMOTED_PROMPT because t3 > t2.
    expect(
      captainBrief(
        {
          captain: {
            promotedAt: IsoDateTime.make(t1),
            kind: "chief",
            kindChangedAt: IsoDateTime.make(t3),
          },
          captainEndedAt: null,
        },
        [{ startedAt: DateTime.makeUnsafe(t2), sameConversation: true }],
        null,
      ),
    ).toBe(`[T3 Code: ${CHIEF_PROMOTED_PROMPT}]`);

    // Downgrading chief -> project preserves promotedAt (t1) and stamps kindChangedAt (t4):
    // captainBrief re-delivers PROMOTED_PROMPT.
    expect(
      captainBrief(
        {
          captain: {
            promotedAt: IsoDateTime.make(t1),
            kindChangedAt: IsoDateTime.make(t4),
          },
          captainEndedAt: null,
        },
        [{ startedAt: DateTime.makeUnsafe(t3), sameConversation: true }],
        null,
      ),
    ).toBe(`[T3 Code: ${PROMOTED_PROMPT}]`);
  });

  it("formats 4-way withCaptainNote across direct user, own subagent (Scribe Tail), Chief sender, and peer captain", () => {
    const userMsg = {
      id: MessageId.make("m-user"),
      role: "user" as const,
      text: "Please route this",
      createdBy: "user" as const,
      scheduledTaskId: undefined,
      senderThreadId: undefined,
      linkedSender: undefined,
    };
    const subagentMsg = {
      id: MessageId.make("m-sub"),
      role: "user" as const,
      text: "[rec:638] #210-229 verbatim voice ask",
      createdBy: "agent" as const,
      scheduledTaskId: undefined,
      senderThreadId: ThreadId.make("thread:scribe-tail-child"),
      linkedSender: undefined,
    };
    const chiefMsg = {
      id: MessageId.make("m-chief"),
      role: "user" as const,
      text: 'User asked verbatim: "fix karaoke tile drag"',
      createdBy: "agent" as const,
      scheduledTaskId: undefined,
      senderThreadId: ThreadId.make("thread:chief"),
      linkedSender: undefined,
    };
    const peerMsg = {
      id: MessageId.make("m-peer"),
      role: "user" as const,
      text: "Done: fixed karaoke tile drag in commit abc1234.",
      createdBy: "agent" as const,
      scheduledTaskId: undefined,
      senderThreadId: ThreadId.make("thread:captain-scribe"),
      linkedSender: undefined,
    };

    // 1. Direct user -> Chief
    const userToChief = withCaptainNote(userMsg.text, userMsg, { captainKind: "chief" });
    expect(userToChief).toContain("you are the chief of captains");
    expect(userToChief).toContain("exact verbatim words");

    // 2. Own subagent (e.g. Scribe Tail Hydrogen child) -> Chief & Project Captain: NOT peer captain!
    const subagentToChief = withCaptainNote(subagentMsg.text, subagentMsg, {
      captainKind: "chief",
      isOwnSubagentSender: true,
    });
    expect(subagentToChief).toContain("came from your own subagent");
    expect(subagentToChief).toContain("do NOT reply back to this subagent via `t3_thread_send`");
    expect(subagentToChief).not.toContain("This message came from a peer agent or captain");

    const subagentToProjectCaptain = withCaptainNote(subagentMsg.text, subagentMsg, {
      captainKind: "project",
      isOwnSubagentSender: true,
    });
    expect(subagentToProjectCaptain).toContain("came from your own subagent");
    expect(subagentToProjectCaptain).toContain(
      "do NOT reply back to this subagent via `t3_thread_send`",
    );
    expect(subagentToProjectCaptain).not.toContain(
      "This message came from a peer agent or captain",
    );

    // 3. Chief sender -> Project Captain: single-voice quiet message_user + report once back to Chief
    const chiefToProject = withCaptainNote(chiefMsg.text, chiefMsg, {
      captainKind: "project",
      senderCaptainKind: "chief",
      isOwnSubagentSender: false,
    });
    expect(chiefToProject).toContain("came from the chief of captains");
    expect(chiefToProject).toContain("keep `message_user` quiet (the chief speaks to the user)");
    expect(chiefToProject).toContain("back to the chief via `t3_thread_send`");

    // 4. Project Captain report -> Chief: synthesize via message_user, no thanks ping-pong
    const peerToChief = withCaptainNote(peerMsg.text, peerMsg, {
      captainKind: "chief",
      senderCaptainKind: "project",
      isOwnSubagentSender: false,
    });
    expect(peerToChief).toContain("came from a project captain");
    expect(peerToChief).toContain("Synthesize verified outcomes");
    expect(peerToChief).toContain('never send empty "got it" or "thanks" replies');

    // 5. External non-captain agent thread (e.g. Scribe Voice Triage / voice router) -> Chief:
    // framed as voice/external dispatch (forward verbatim words + links, never reply back to sender thread).
    const voiceRouterMsg = {
      id: MessageId.make("m-voice-router"),
      role: "user" as const,
      text: '[rec:638] #929-932 🎩: "make karaoke mode draggable" https://scribe.example/rec/638 /tmp/shot.png',
      createdBy: "agent" as const,
      scheduledTaskId: undefined,
      senderThreadId: ThreadId.make("mcp:194b25aa-2857-4946-9e4f-d8f480b99ba8"),
      linkedSender: undefined,
    };
    const externalVoiceToChief = withCaptainNote(voiceRouterMsg.text, voiceRouterMsg, {
      captainKind: "chief",
      senderCaptainKind: undefined,
      isOwnSubagentSender: false,
    });
    expect(externalVoiceToChief).toContain("external non-captain agent thread");
    expect(externalVoiceToChief).toContain(
      "do NOT reply or ping-pong back to that sender thread via `t3_thread_send`",
    );
    expect(externalVoiceToChief).toContain("dispatch the user's exact verbatim words");
    expect(externalVoiceToChief).not.toContain("Synthesize verified outcomes");
  });

  it("renders chief of captains attribution in withMessageSenderNote and role notices", () => {
    const attributed = withMessageSenderNote(
      {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("thread:chief"),
      },
      'Michael asked: "ship native chief rank"',
      {
        title: "captain of captains",
        projectTitle: "general",
        captain: true,
        captainKind: "chief",
      },
    );
    expect(attributed).toBe(
      '[T3 Code: chief of captains "captain of captains" (project "general", thread "thread:chief") sent this message, not the user.]\n\nMichael asked: "ship native chief rank"',
    );

    const notice = captainRoleNotice(
      {
        type: "thread.captain.set",
        commandId: CommandId.make("cmd-chief"),
        threadId: ThreadId.make("thread:chief"),
        captain: true,
        captainKind: "chief",
      },
      DateTime.makeUnsafe("2026-12-29T12:00:00.000Z"),
    );
    expect(notice.message).toBe("Became the chief of captains");
  });
});
