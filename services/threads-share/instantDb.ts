import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  renderThreadShareOgSvg,
  type ThreadShareArtInput,
} from "../../packages/shared/src/threadShareArt.ts";
import {
  resvgBinaryPath,
  resvgFontArgs,
  threadsShareArtDir,
  type ThreadsShareInstantConfig,
} from "./config.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export interface InstantQueryIdentity {
  readonly email?: string | null;
  readonly asGuest?: boolean;
  readonly admin?: boolean;
}

export class SelfHostedInstantClient {
  private readonly cfg: ThreadsShareInstantConfig;

  constructor(cfg: ThreadsShareInstantConfig) {
    this.cfg = cfg;
  }

  get appId(): string {
    return this.cfg.appId;
  }

  get apiUrl(): string {
    return this.cfg.apiUrl;
  }

  get ownerEmail(): string {
    return this.cfg.ownerEmail;
  }

  private headers(identity: InstantQueryIdentity = { admin: true }): Record<string, string> {
    const h: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${this.cfg.adminToken}`,
      "app-id": this.cfg.appId,
    };
    if (!identity.admin) {
      if (identity.email) {
        h["as-email"] = identity.email.toLowerCase();
      } else {
        h["as-guest"] = "true";
      }
    }
    return h;
  }

  async query<T = Record<string, unknown>>(
    query: Record<string, unknown>,
    identity: InstantQueryIdentity = { admin: true },
  ): Promise<T> {
    const res = await fetch(`${this.cfg.apiUrl}/admin/query`, {
      method: "POST",
      headers: this.headers(identity),
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`InstantDB query failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async transact(
    steps: ReadonlyArray<ReadonlyArray<unknown>>,
    identity: InstantQueryIdentity = { admin: true },
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.cfg.apiUrl}/admin/transact`, {
      method: "POST",
      headers: this.headers(identity),
      body: JSON.stringify({ steps }),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`InstantDB transact failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  }

  /** Ensures a $users row exists for `email` and returns a fresh InstantDB user refresh token. */
  async mintUserRefreshToken(
    email: string,
  ): Promise<{ readonly id: string; readonly refreshToken: string }> {
    const normalized = email.trim().toLowerCase();
    const res = await fetch(`${this.cfg.apiUrl}/admin/refresh_tokens`, {
      method: "POST",
      headers: this.headers({ admin: true }),
      body: JSON.stringify({ email: normalized }),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `InstantDB mintUserRefreshToken failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
    const parsed = JSON.parse(text) as { user?: { id?: string; refresh_token?: string } };
    if (!parsed.user?.refresh_token) {
      throw new Error("InstantDB returned no refresh_token");
    }
    return { id: parsed.user.id ?? "", refreshToken: parsed.user.refresh_token };
  }

  /** Signs out every active InstantDB token for a revoked email. */
  async signOutEmail(email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    await fetch(`${this.cfg.apiUrl}/admin/sign_out`, {
      method: "POST",
      headers: this.headers({ admin: true }),
      body: JSON.stringify({ email: normalized }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
  }
}

export async function renderAndCacheOgPng(input: ThreadShareArtInput): Promise<{
  readonly pngPath: string;
  readonly artHash: string;
  readonly svg: string;
}> {
  const { svg, artHash } = renderThreadShareOgSvg(input);
  const artDir = threadsShareArtDir();
  const safeSlug = input.slug.replace(/[^A-Za-z0-9_-]/g, "");
  const pngPath = NodePath.join(artDir, `${safeSlug}.${artHash}.png`);
  if (NodeFS.existsSync(pngPath)) {
    return { pngPath, artHash, svg };
  }

  const tmpSvg = NodePath.join(artDir, `.${safeSlug}.${artHash}.${process.pid}.svg`);
  const tmpPng = NodePath.join(artDir, `.${safeSlug}.${artHash}.${process.pid}.png`);
  NodeFS.writeFileSync(tmpSvg, svg, "utf8");
  try {
    await execFileAsync(
      resvgBinaryPath(),
      [tmpSvg, tmpPng, "--width", "1200", "--height", "630", ...resvgFontArgs()],
      { timeout: 10_000 },
    );
    NodeFS.renameSync(tmpPng, pngPath);
  } finally {
    if (NodeFS.existsSync(tmpSvg)) NodeFS.unlinkSync(tmpSvg);
    if (NodeFS.existsSync(tmpPng)) NodeFS.unlinkSync(tmpPng);
  }

  return { pngPath, artHash, svg };
}
