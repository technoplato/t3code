import { describe, expect, it } from "vite-plus/test";

import {
  deterministicShareEntityId,
  isClientProjectPath,
  redactSharedText,
  verifyPullQuoteAgainstRedacted,
} from "./threadShareRedact.ts";

describe("threadShareRedact", () => {
  it("scrubs runtime secrets, JWTs, API keys, paths, tailnet IPs, device UDIDs, and emails", () => {
    const raw = [
      "Token: sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
      "JWT: eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890",
      "Path: /Users/blackflag/Development/t3code/apps/server/src/index.ts",
      "Tailnet: http://100.83.41.70:8790",
      "Device: 00008150-001915CC0178401C",
      "Owner: halfjew22@gmail.com and placeholder user@example.com",
      "Custom secret: super-secret-runtime-value-9999",
    ].join("\n");

    const scrubbed = redactSharedText(raw, {
      extraSecrets: ["super-secret-runtime-value-9999"],
    });

    expect(scrubbed).not.toContain("sk-ant-api03");
    expect(scrubbed).not.toContain("eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(scrubbed).not.toContain("/Users/blackflag/");
    expect(scrubbed).toContain("~/Development/t3code/apps/server/src/index.ts");
    expect(scrubbed).not.toContain("100.83.41.70");
    expect(scrubbed).toContain("[tailnet-ip]");
    expect(scrubbed).not.toContain("00008150-001915CC0178401C");
    expect(scrubbed).toContain("[device-udid]");
    expect(scrubbed).not.toContain("halfjew22@gmail.com");
    expect(scrubbed).toContain("user@example.com");
    expect(scrubbed).not.toContain("super-secret-runtime-value-9999");
  });

  it("refuses public sharing for client workspaces", () => {
    expect(isClientProjectPath("/Users/blackflag/Development/silvia/app")).toBe(true);
    expect(isClientProjectPath("/Users/blackflag/Development/sylvia")).toBe(true);
    expect(isClientProjectPath("/Users/blackflag/Development/t3code")).toBe(false);
  });

  it("grounds pull quotes against redacted text and falls back cleanly", () => {
    const corpus = ["Gate identity, not paths, so public links and CF Access coexist."];
    expect(verifyPullQuoteAgainstRedacted("Gate identity, not paths", corpus)).toBe(
      "Gate identity, not paths",
    );
    expect(verifyPullQuoteAgainstRedacted("Totally fabricated sentence", corpus)).toBe(
      "Gate identity, not paths, so public links and CF Access coexist.",
    );
  });

  it("generates deterministic UUIDv5 IDs for idempotent message upserts", () => {
    const a = deterministicShareEntityId("thread-1:msg-42");
    const b = deterministicShareEntityId("thread-1:msg-42");
    const c = deterministicShareEntityId("thread-1:msg-43");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
