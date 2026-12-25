import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";
import { describe, expect, it } from "vite-plus/test";

import {
  createSessionCookieHeader,
  readSessionCookie,
  verifyCloudflareAccessRequest,
} from "./cfAccess.ts";
import type { ThreadsShareInstantConfig } from "./config.ts";

const FUTURE_EXP_SEC = 4_102_444_800; // 2100-01-01T00:00:00Z

const testCfg: ThreadsShareInstantConfig = {
  publicOrigin: "https://threads.example.com",
  apiUrl: "http://127.0.0.1:28888",
  appId: "6b2238f5-fcfd-4e06-bba6-939754b98fab",
  adminToken: "admin-token",
  ownerEmail: "halfjew22@gmail.com",
  sessionSecret: NodeCrypto.randomBytes(32).toString("base64url"),
  cfTeamDomain: "chimaeramedia.cloudflareaccess.com",
};

describe("threads-share security guards", () => {
  it("never trusts a raw Cf-Access-Authenticated-User-Email header without a signed JWT", async () => {
    const fakeReq = {
      headers: {
        "cf-access-authenticated-user-email": "halfjew22@gmail.com",
      },
    } as unknown as NodeHttp.IncomingMessage;
    const identity = await verifyCloudflareAccessRequest(fakeReq, testCfg);
    expect(identity).toBeNull();
  });

  it("rejects tampered or unsigned Cf-Access-Jwt-Assertion tokens", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", kid: "fake" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        email: "halfjew22@gmail.com",
        iss: "https://chimaeramedia.cloudflareaccess.com",
        exp: FUTURE_EXP_SEC,
      }),
    ).toString("base64url");
    const fakeReq = {
      headers: {
        "cf-access-jwt-assertion": `${header}.${payload}.invalidsig`,
      },
    } as unknown as NodeHttp.IncomingMessage;
    const identity = await verifyCloudflareAccessRequest(fakeReq, testCfg);
    expect(identity).toBeNull();
  });

  it("round-trips HMAC-signed session cookies and rejects tampered cookies", () => {
    const session = {
      email: "alice@example.com",
      isOwner: false,
      instantToken: "tok-123",
      exp: FUTURE_EXP_SEC,
    };
    const header = createSessionCookieHeader(session, testCfg, true);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");

    const cookiePair = header.split(";")[0]!;
    const validReq = { headers: { cookie: cookiePair } } as unknown as NodeHttp.IncomingMessage;
    expect(readSessionCookie(validReq, testCfg)).toEqual(session);

    const tamperedReq = {
      headers: { cookie: `${cookiePair}tampered` },
    } as unknown as NodeHttp.IncomingMessage;
    expect(readSessionCookie(tamperedReq, testCfg)).toBeNull();
  });
});
