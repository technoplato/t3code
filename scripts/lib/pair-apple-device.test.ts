import { describe, expect, it } from "vite-plus/test";

import {
  buildDevicePairingUrl,
  findNewPairedSession,
  isCoreDeviceLockedError,
  parsePairCliOutput,
  pickPreferredLanIpv4,
  redactPairingUrl,
} from "./pair-apple-device.mjs";

describe("pair-apple-device helpers", () => {
  it("parses pairing URL, token, and expiry from `t3 pair` output", () => {
    const sample = [
      "Pairing with blackflags-Mac-Mini (http://127.0.0.1:3773).",
      "",
      "Pairing URL: http://192.168.68.76:3773/#token=secret-token-123",
      "App link: t3code://connections/new?pairingUrl=...",
      "Token: secret-token-123",
      "Expires: 2026-12-05T21:30:00.000Z",
    ].join("\n");

    expect(parsePairCliOutput(sample)).toEqual({
      pairingUrl: "http://192.168.68.76:3773/#token=secret-token-123",
      token: "secret-token-123",
      expiresAt: "2026-12-05T21:30:00.000Z",
    });
  });

  it("builds and redacts pairing URLs cleanly", () => {
    const built = buildDevicePairingUrl({
      baseUrl: "http://192.168.68.76:3773",
      token: "abc+123",
    });
    expect(built).toBe("http://192.168.68.76:3773/#token=abc%2B123");
    expect(redactPairingUrl(built)).toBe("http://192.168.68.76:3773/#token=%3Credacted%3E");
  });

  it("prefers en0 LAN IPv4 over Tailscale CGNAT and loopback", () => {
    const ip = pickPreferredLanIpv4({
      lo0: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      utun4: [
        {
          address: "100.100.58.69",
          netmask: "255.255.255.255",
          family: "IPv4",
          mac: "",
          internal: false,
          cidr: "100.100.58.69/32",
        },
      ],
      en1: [
        {
          address: "192.168.68.115",
          netmask: "255.255.252.0",
          family: "IPv4",
          mac: "",
          internal: false,
          cidr: "192.168.68.115/22",
        },
      ],
      en0: [
        {
          address: "192.168.68.76",
          netmask: "255.255.252.0",
          family: "IPv4",
          mac: "",
          internal: false,
          cidr: "192.168.68.76/22",
        },
      ],
    });
    expect(ip).toBe("192.168.68.76");
  });

  it("detects CoreDevice locked errors", () => {
    expect(
      isCoreDeviceLockedError(
        "ERROR: The operation failed because the device was still locked. (com.apple.dt.CoreDeviceError error 10003 (0x2713))",
      ),
    ).toBe(true);
    expect(isCoreDeviceLockedError("OK")).toBe(false);
  });

  it("matches newly issued Vision Pro DPoP sessions", () => {
    const sessions = [
      {
        session_id: "old-ipad",
        method: "dpop-access-token",
        client_label: "iPad",
        client_os: "iOS",
        issued_at: "2026-12-04T12:00:00.000Z",
        last_connected_at: "2026-12-05T13:00:00.000Z",
        revoked_at: null,
      },
      {
        session_id: "new-vision",
        method: "dpop-access-token",
        client_label: "Apple Vision Pro",
        client_os: "visionOS",
        issued_at: "2026-12-05T21:25:05.000Z",
        last_connected_at: "2026-12-05T21:25:06.000Z",
        revoked_at: null,
      },
    ];
    expect(
      findNewPairedSession(sessions, {
        issuedAfterIso: "2026-12-05T21:25:00.000Z",
        expectedLabel: "Apple Vision Pro",
      })?.session_id,
    ).toBe("new-vision");
  });
});
