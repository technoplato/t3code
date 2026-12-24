import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

import type { ThreadsShareInstantConfig } from "./config.ts";

const ALLOWED_HTTP_PATHS = new Set([
  "/runtime/auth/sign_in_guest",
  "/runtime/auth/verify_refresh_token",
]);

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * Strictly app-ID-locked HTTP proxy for InstantDB client runtime routes.
 * Blocks /admin, /dash, /superadmin, and any payload targeting a different InstantDB app (e.g. Scribe).
 */
export async function handleInstantRuntimeHttpProxy(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  subpath: string,
  cfg: ThreadsShareInstantConfig,
): Promise<void> {
  if (req.method !== "POST" || !ALLOWED_HTTP_PATHS.has(subpath)) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "InstantDB path forbidden on public proxy" }));
    return;
  }

  const chunks: Array<Buffer> = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 64 * 1024) {
      res.writeHead(413, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Payload too large" }));
      return;
    }
    chunks.push(buf);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid JSON" }));
    return;
  }

  const requestedAppId = body["app-id"] ?? body["app_id"];
  if (requestedAppId !== undefined && requestedAppId !== cfg.appId) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "InstantDB app-id forbidden" }));
    return;
  }
  const lockedBody = { ...body, "app-id": cfg.appId };

  try {
    const upstream = await fetch(`${cfg.apiUrl}${subpath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(lockedBody),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") || "application/json",
      "cache-control": "no-store",
    });
    res.end(text);
  } catch {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "InstantDB upstream unavailable" }));
  }
}

/**
 * Minimal RFC-6455 frame encoder/decoder so our `/_instant/runtime/session` WebSocket proxy
 * inspects every client JSON frame and strictly enforces `app-id === cfg.appId` before forwarding
 * to Node's built-in `WebSocket` connected to `ws://127.0.0.1:28888/runtime/session`.
 */
function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function closeClientSocket(socket: NodeStream.Duplex, code: number, reason: string): void {
  if (socket.destroyed) return;
  const reasonBuf = Buffer.from(reason, "utf8");
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  try {
    socket.write(encodeWsFrame(0x8, payload));
  } catch {
    // ignore
  }
  socket.end();
}

export function handleInstantRuntimeWsUpgrade(
  req: NodeHttp.IncomingMessage,
  socket: NodeStream.Duplex,
  head: Buffer,
  cfg: ThreadsShareInstantConfig,
): void {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname !== "/_instant/runtime/session") {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const queryAppId = url.searchParams.get("app_id") ?? url.searchParams.get("app-id");
  if (queryAppId && queryAppId !== cfg.appId) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const key = req.headers["sec-websocket-key"];
  if (!key || Array.isArray(key)) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const accept = NodeCrypto.createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  const upstreamWsUrl = `${cfg.apiUrl.replace(/^http/, "ws")}/runtime/session`;
  const upstream = new WebSocket(upstreamWsUrl);
  const pendingToUpstream: Array<string> = [];
  let buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

  upstream.addEventListener("open", () => {
    for (const msg of pendingToUpstream.splice(0)) {
      upstream.send(msg);
    }
  });

  upstream.addEventListener("message", (event) => {
    if (socket.destroyed) return;
    const text = typeof event.data === "string" ? event.data : String(event.data);
    socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
  });

  upstream.addEventListener("close", (event) => {
    closeClientSocket(socket, event.code || 1000, event.reason || "upstream closed");
  });

  upstream.addEventListener("error", () => {
    closeClientSocket(socket, 1011, "upstream error");
  });

  const handleClientText = (text: string) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      closeClientSocket(socket, 1008, "invalid JSON frame");
      upstream.close();
      return;
    }

    const op = typeof parsed.op === "string" ? parsed.op : "";
    const frameAppId = parsed["app-id"] ?? parsed["app_id"];
    if (frameAppId !== undefined && frameAppId !== cfg.appId) {
      closeClientSocket(socket, 1008, "app-id forbidden");
      upstream.close();
      return;
    }
    if (op === "init") {
      parsed["app-id"] = cfg.appId;
    }
    const serialized = JSON.stringify(parsed);
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(serialized);
    } else if (upstream.readyState === WebSocket.CONNECTING) {
      pendingToUpstream.push(serialized);
    }
  };

  const drainBuffer = () => {
    while (buffer.length >= 2) {
      const b0 = buffer[0]!;
      const b1 = buffer[1]!;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        payloadLen = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (payloadLen > 2 * 1024 * 1024) {
        closeClientSocket(socket, 1009, "frame too big");
        upstream.close();
        return;
      }
      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i]! ^ mask[i % 4]!;
        }
        payload = unmasked;
      }
      buffer = buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        upstream.close();
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        socket.write(encodeWsFrame(0xa, payload));
      } else if (opcode === 0x1) {
        handleClientText(payload.toString("utf8"));
      }
    }
  };

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drainBuffer();
  });
  socket.on("close", () => {
    if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
      upstream.close();
    }
  });
  socket.on("error", () => {
    try {
      upstream.close();
    } catch {
      // ignore
    }
  });
  if (buffer.length > 0) drainBuffer();
}
