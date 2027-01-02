import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { RelayEnvironmentConnectNotAuthorizedError } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";

import {
  addExistingEnvironmentRoutePrompt,
  existingEnvironmentFromError,
  isHostCredentialRefusal,
  mapManagedRelayError,
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
  pairingOriginForDisplay,
} from "./errors.ts";
import { ConnectionBlockedError } from "./model.ts";
import { ManagedRelayRequestFailedError } from "../relay/managedRelay.ts";

describe("mapManagedRelayError", () => {
  it("retries a tunnel that is still being set up, and blocks other refusals", () => {
    const mapConnectRefusal = (reason: RelayEnvironmentConnectNotAuthorizedError["reason"]) => {
      const relayError = new RelayEnvironmentConnectNotAuthorizedError({
        code: "environment_connect_not_authorized",
        reason,
        traceId: "trace-connect-refused",
      });
      return mapManagedRelayError(
        new ManagedRelayRequestFailedError({
          action: "connect relay environment",
          cause: relayError,
          relayError,
        }),
      );
    };

    expect(mapConnectRefusal("managed_endpoint_allocation_not_ready")).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "endpoint-unavailable",
      detail: "The environment's T3 Connect tunnel is still being set up.",
      traceId: "trace-connect-refused",
    });
    expect(mapConnectRefusal("endpoint_provider_not_managed")).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
      detail: expect.stringContaining("turn T3 Connect on"),
    });
    expect(mapConnectRefusal(undefined)).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
    });
  });
});

describe("mapRemoteEnvironmentError / mapRemoteDpopEnvironmentError", () => {
  it("maps expired and revoked sessions without adding a clock-skew hint", () => {
    const expired = new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-expired",
    });
    const mappedDirect = mapRemoteEnvironmentError(expired, "direct");
    expect(mappedDirect).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
      hop: "server",
      via: "direct",
    });
    expect(isHostCredentialRefusal(mappedDirect)).toBe(true);

    const mappedDpop = mapRemoteDpopEnvironmentError(expired, "direct");
    expect(mappedDpop).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
    });
    expect(mappedDpop.detail).not.toContain("clock skew");

    const revoked = mapRemoteDpopEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked",
      }),
      "direct",
    );
    expect(revoked).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
    });
    expect(isHostCredentialRefusal(revoked)).toBe(true);
  });

  it("maps missing credentials and non-clock DPoP proof failures to distinct causes", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "trace-missing",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    });

    expect(
      mapRemoteDpopEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "invalid_credential",
          dpopFailureReason: "request_mismatch",
          traceId: "trace-dpop",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "dpop_proof_rejected",
    });
  });
});

describe("existing environment route helpers", () => {
  it("extracts existingEnvironment only from ConnectionBlockedError carrying it", () => {
    const environmentId = EnvironmentId.make("env-big-mac");
    const blocked = new ConnectionBlockedError({
      reason: "configuration",
      detail: "Already saved",
      existingEnvironment: { environmentId, label: "Big Mac" },
    });
    expect(existingEnvironmentFromError(blocked)).toEqual({
      environmentId,
      label: "Big Mac",
    });
    expect(
      existingEnvironmentFromError(
        new ConnectionBlockedError({ reason: "configuration", detail: "Other" }),
      ),
    ).toBeNull();
    expect(existingEnvironmentFromError(new Error("plain"))).toBeNull();
  });

  it("strips tokens, queries, and userinfo and resolves scheme-less host:port origins cleanly", () => {
    expect(
      pairingOriginForDisplay("https://user:pass@t3.pisspoursoftware.xyz/pair?foo=1#token=secret"),
    ).toBe("https://t3.pisspoursoftware.xyz");
    expect(pairingOriginForDisplay("https://user:pass@t3.pisspoursoftware.xyz/pair?foo=1")).toBe(
      "https://t3.pisspoursoftware.xyz",
    );
    expect(pairingOriginForDisplay("http://192.168.68.76:3773#token=secret")).toBe(
      "http://192.168.68.76:3773",
    );
    expect(
      pairingOriginForDisplay("https://app.t3.codes/?host=big-mac.local:3773#token=secret"),
    ).toBe("https://big-mac.local:3773");
    expect(pairingOriginForDisplay("big-mac.local:3773")).toBe("https://big-mac.local:3773");
    expect(pairingOriginForDisplay("localhost:3773")).toBe("https://localhost:3773");
    expect(pairingOriginForDisplay("t3.pisspoursoftware.xyz")).toBe(
      "https://t3.pisspoursoftware.xyz",
    );
    expect(pairingOriginForDisplay("192.168.68.76")).toBe("https://192.168.68.76");
    expect(pairingOriginForDisplay("192.168.68.76:3773")).toBe("https://192.168.68.76:3773");
    expect(pairingOriginForDisplay("user:pass@big-mac.local:3773/pair?a=1#token=secret")).toBe(
      "https://big-mac.local:3773",
    );
    expect(pairingOriginForDisplay("ftp://user:pass@bad.example/path?q=1#token=secret")).toBe(
      "ftp://bad.example/path",
    );

    const prompt = addExistingEnvironmentRoutePrompt({
      host: "https://t3.pisspoursoftware.xyz/#token=top-secret",
      label: "Big Mac",
    });
    expect(prompt.title).toBe("Add route to Big Mac?");
    expect(prompt.description).toContain("https://t3.pisspoursoftware.xyz");
    expect(prompt.description).not.toContain("top-secret");
    expect(prompt.confirmLabel).toBe("Add route");

    const schemeLessPrompt = addExistingEnvironmentRoutePrompt({
      host: "big-mac.local:3773",
      label: "Big Mac",
    });
    expect(schemeLessPrompt.description).toContain("https://big-mac.local:3773");
    expect(schemeLessPrompt.description).not.toContain("null");
  });
});
