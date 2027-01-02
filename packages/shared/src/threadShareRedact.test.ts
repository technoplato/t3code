import { describe, expect, it } from "vite-plus/test";

import {
  containsLiteralRedacted,
  entityEmojiMask,
  TANDEM_MASK_PUBLIC_VECTOR_KEY,
} from "./entityEmojiMask.ts";
import {
  collectRuntimeEnvSecrets,
  deterministicShareEntityId,
  isClientProjectPath,
  parseClientProjects,
  redactSharedText,
  verifyPullQuoteAgainstRedacted,
} from "./threadShareRedact.ts";

describe("threadShareRedact", () => {
  it("replaces secrets, JWTs, API keys, tailnet IPs, device UDIDs, and emails with stable 3-emoji stacks and zero literal REDACTED", () => {
    const apiKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456";
    const jwt = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890";
    const tailnetIp = "100.64.0.42";
    const deviceUdid = "00001234-ABCDEF0123456789";
    const privateEmail = "user@acme.example";
    const customSecret = "super-secret-runtime-value-9999";

    const raw = [
      `Token: ${apiKey}`,
      `Header: Authorization: Bearer ${apiKey}`,
      `JWT: ${jwt}`,
      "Path: /Users/dev/Development/t3code/apps/server/src/index.ts",
      `Tailnet: http://${tailnetIp}:8790`,
      `Device: ${deviceUdid}`,
      `Owner: ${privateEmail} and placeholder user@example.com`,
      `Custom secret: ${customSecret}`,
      `Env: API_KEY=${customSecret}`,
    ].join("\n");

    const options = {
      extraSecrets: [customSecret],
      shareSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    } as const;

    const scrubbed = redactSharedText(raw, options);

    const expectedApiMask = entityEmojiMask(apiKey, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    }).stack;
    const expectedTailnetMask = entityEmojiMask(tailnetIp, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    }).stack;
    const expectedUdidMask = entityEmojiMask(deviceUdid, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    }).stack;
    const expectedEmailMask = entityEmojiMask(privateEmail, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    }).stack;
    const expectedCustomMask = entityEmojiMask(customSecret, {
      secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    }).stack;

    expect(scrubbed).not.toContain("sk-ant-api03");
    expect(scrubbed).not.toContain("eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(scrubbed).not.toContain("/Users/dev/");
    expect(scrubbed).toContain("~/Development/t3code/apps/server/src/index.ts");
    expect(scrubbed).not.toContain(tailnetIp);
    expect(scrubbed).not.toContain(deviceUdid);
    expect(scrubbed).not.toContain(privateEmail);
    expect(scrubbed).toContain("user@example.com");
    expect(scrubbed).not.toContain(customSecret);

    // Zero literal [redacted-*], [device-udid], [tailnet-ip], [email], or REDACTED placeholders.
    expect(containsLiteralRedacted(scrubbed, { includeSharePlaceholders: true })).toBe(false);
    expect(scrubbed).not.toMatch(/\[redacted|\[device-udid\]|\[tailnet-ip\]|\[email\]/iu);

    // Exact Python-parity 3-emoji stacks, stable across repeated references (no double-masking).
    expect(scrubbed).toContain(`Token: ${expectedApiMask}`);
    expect(scrubbed).toContain(`Header: Authorization: Bearer ${expectedApiMask}`);
    expect(scrubbed).toContain(`Tailnet: http://${expectedTailnetMask}:8790`);
    expect(scrubbed).toContain(`Device: ${expectedUdidMask}`);
    expect(scrubbed).toContain(`Owner: ${expectedEmailMask} and placeholder user@example.com`);
    expect(scrubbed).toContain(`Custom secret: ${expectedCustomMask}`);
    expect(scrubbed).toContain(`Env: API_KEY=${expectedCustomMask}`);

    // Different shares with different salts produce non-correlating masks.
    const otherShare = redactSharedText(raw, {
      ...options,
      shareSalt: "different-share-salt-0123456789abcdef",
    });
    expect(otherShare).not.toContain(expectedApiMask);
    expect(containsLiteralRedacted(otherShare, { includeSharePlaceholders: true })).toBe(false);
  });

  it("masks entire composite secrets instead of leaking unmasked heads or tails around inner tokens", () => {
    const ghToken = "ghp_12345678901234567890";
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const runtimeSecret = "runtime-env-secret-123456";

    const fullBearer = `${ghToken}.SECRETTAIL`;
    const fullAccessToken = `SECRETHEAD:${ghToken}:SECRETTAIL`;
    const fullUrlPass = `SECRETHEAD-${awsKey}`;
    const fullEnvBearer = `ENVHEAD-${runtimeSecret}-ENVTAIL`;
    const fullEnvVar = `ENVHEAD:${runtimeSecret}:ENVTAIL`;
    const fullEnvUrlPass = `ENVHEAD-${runtimeSecret}-URLTAIL`;

    const raw = [
      `Authorization: Bearer ${fullBearer}`,
      `Standalone: Bearer ${fullBearer}`,
      `ACCESS_TOKEN=${fullAccessToken}`,
      `URL: https://bob:${fullUrlPass}@host.dev/x`,
      `Authorization: Bearer ${fullEnvBearer}`,
      `Inline: Bearer ${fullEnvBearer}`,
      `API_KEY=${fullEnvVar}`,
      `EnvURL: https://bob:${fullEnvUrlPass}@host.dev/y`,
      `PlainToken: ${ghToken}`,
      `HeaderSameToken: Authorization: Bearer ${ghToken}`,
    ].join("\n");

    const options = {
      extraSecrets: [runtimeSecret],
      shareSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    } as const;

    const scrubbed = redactSharedText(raw, options);

    for (const leaked of [
      "SECRETTAIL",
      "SECRETHEAD",
      "ENVHEAD",
      "ENVTAIL",
      "URLTAIL",
      ghToken,
      awsKey,
      runtimeSecret,
    ]) {
      expect(scrubbed).not.toContain(leaked);
    }

    const maskFor = (value: string) =>
      entityEmojiMask(value, {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-02",
      }).stack;

    expect(scrubbed).toContain(`Authorization: Bearer ${maskFor(fullBearer)}`);
    expect(scrubbed).toContain(`Standalone: Bearer ${maskFor(fullBearer)}`);
    expect(scrubbed).toContain(`ACCESS_TOKEN=${maskFor(fullAccessToken)}`);
    expect(scrubbed).toContain(`URL: https://bob:${maskFor(fullUrlPass)}@host.dev/x`);
    expect(scrubbed).toContain(`Authorization: Bearer ${maskFor(fullEnvBearer)}`);
    expect(scrubbed).toContain(`Inline: Bearer ${maskFor(fullEnvBearer)}`);
    expect(scrubbed).toContain(`API_KEY=${maskFor(fullEnvVar)}`);
    expect(scrubbed).toContain(`EnvURL: https://bob:${maskFor(fullEnvUrlPass)}@host.dev/y`);
    // Exact standalone match + exact Authorization Bearer match still share one mask without double-masking.
    expect(scrubbed).toContain(`PlainToken: ${maskFor(ghToken)}`);
    expect(scrubbed).toContain(`HeaderSameToken: Authorization: Bearer ${maskFor(ghToken)}`);
  });

  it("handles doubled Bearer keywords, comma-adjacent Bearer tokens, and whitespace-only extraSecrets", () => {
    const opaqueToken = "opaqueToken0123456789abcdef";
    const ghToken = "ghp_12345678901234567890";
    const options = {
      shareSalt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-02",
    } as const;
    const maskFor = (value: string) =>
      entityEmojiMask(value, {
        secretKey: TANDEM_MASK_PUBLIC_VECTOR_KEY,
        dateUtc: "2027-01-02",
      }).stack;

    const doubled = redactSharedText(`Bearer Bearer ${opaqueToken}`, options);
    expect(doubled).not.toContain(opaqueToken);
    expect(doubled).toBe(`Bearer Bearer ${maskFor(opaqueToken)}`);

    const doubledComposite = redactSharedText(`Bearer Bearer ${ghToken}.SECRETTAIL`, options);
    expect(doubledComposite).not.toContain(ghToken);
    expect(doubledComposite).not.toContain("SECRETTAIL");
    expect(doubledComposite).toBe(`Bearer Bearer ${maskFor(`${ghToken}.SECRETTAIL`)}`);

    const commaAdjacent = redactSharedText(`PASSWORD=/abcdefgh,Bearer ${opaqueToken}`, options);
    expect(commaAdjacent).not.toContain("/abcdefgh");
    expect(commaAdjacent).not.toContain(opaqueToken);
    expect(commaAdjacent).toContain(maskFor(opaqueToken));

    const commaAdjacentComposite = redactSharedText(
      `PASSWORD=/abcdefgh,Bearer ${ghToken}.SECRETTAIL`,
      options,
    );
    expect(commaAdjacentComposite).not.toContain("/abcdefgh");
    expect(commaAdjacentComposite).not.toContain(ghToken);
    expect(commaAdjacentComposite).not.toContain("SECRETTAIL");
    expect(commaAdjacentComposite).toContain(maskFor(`${ghToken}.SECRETTAIL`));

    const authCommaTail = redactSharedText(
      "Authorization: Bearer abcdefgh12345678,SECRETTAIL99",
      options,
    );
    expect(authCommaTail).not.toContain("abcdefgh12345678");
    expect(authCommaTail).not.toContain("SECRETTAIL99");
    expect(authCommaTail).toBe(`Authorization: Bearer ${maskFor("abcdefgh12345678,SECRETTAIL99")}`);

    const authSemicolonTail = redactSharedText(
      "Authorization: Basic bob:hunter2;SECRETTAIL99",
      options,
    );
    expect(authSemicolonTail).not.toContain("bob:hunter2");
    expect(authSemicolonTail).not.toContain("SECRETTAIL99");
    expect(authSemicolonTail).toBe(`Authorization: Basic ${maskFor("bob:hunter2;SECRETTAIL99")}`);

    const whitespaceInput = `Keep   exact${" ".repeat(20)}spacing intact`;
    const withBlankSecrets = redactSharedText(whitespaceInput, {
      ...options,
      extraSecrets: [" ".repeat(20), "\t\n ".repeat(8)],
    });
    expect(withBlankSecrets).toBe(whitespaceInput);
    expect(
      collectRuntimeEnvSecrets({
        API_KEY: " ".repeat(20),
        AUTH_TOKEN: "\t\n ".repeat(8),
        REAL_SECRET: "actual-runtime-secret-1234",
      }),
    ).toEqual(["actual-runtime-secret-1234"]);
  });

  it("finds a client's workspace by the names and folders in the private list", () => {
    const clients = parseClientProjects(
      JSON.stringify({ names: ["Acme"], folders: ["~/Work/Northwind/"] }),
      "/Users/dev",
    );
    if (clients === null) throw new Error("expected a client list");
    for (const path of [
      "/Users/dev/Development/acme",
      "/Users/dev/Development/Acme/app/",
      "/Users/dev/Development/acme-client",
      "/Users/dev/worktrees/acme-app/web",
      "/Users/dev/Work/Northwind",
      "/Users/dev/Work/northwind/site",
    ]) {
      expect(isClientProjectPath(path, clients), path).toBe(true);
    }
    for (const path of [
      "/Users/dev/Development/t3code",
      "/Users/dev/Development/acmeology",
      "/Users/dev/Work/Northwinds",
      null,
    ]) {
      expect(isClientProjectPath(path, clients), String(path)).toBe(false);
    }
  });

  it("does not read a broken client list as a list without clients", () => {
    for (const raw of ["", "{", "[]", "{}", "null", '{"names":"acme"}', '{"folders":[1]}']) {
      expect(parseClientProjects(raw, "/Users/dev"), raw).toBeNull();
    }
    const none = parseClientProjects('{"names":["", " "],"folders":[]}', "/Users/dev");
    expect(none).toEqual({ names: [], folders: [] });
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
