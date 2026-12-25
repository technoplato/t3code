#!/usr/bin/env node
// Cloudflare Access manager for the threads share site: status | setup-public | enable-auth-gate | enable-t3-gate.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const ACCOUNT_ID = "d6f9ebd4f56b194ca634d758929cde28";
const PUBLIC_POLICY_ID = "eb53a37f-4c48-4ab2-bb61-105bac2509f2";
const CONFIG_PATH = NodePath.join(NodeOS.homedir(), ".t3-custom", "threads-share", "instant.json");
const HOST = new URL(
  process.env.T3_THREADS_SHARE_ORIGIN ||
    JSON.parse(NodeFS.readFileSync(CONFIG_PATH, "utf8")).publicOrigin,
).host;

function loadCfToken() {
  const envPath = NodePath.join(NodeOS.homedir(), ".config", "knophy-host", "access.env");
  for (const line of NodeFS.readFileSync(envPath, "utf8").split("\n")) {
    if (line.trim().startsWith("CLOUDFLARE_API_TOKEN=")) {
      return line
        .split("=")[1]
        .trim()
        .replace(/^['"]|['"]$/g, "");
    }
  }
  throw new Error(`CLOUDFLARE_API_TOKEN not found in ${envPath}`);
}

const token = loadCfToken();

async function cf(endpoint, { method = "GET", body } = {}) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}${endpoint}`,
    {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(method !== "GET" && body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
  );
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(
      `Cloudflare API ${method} ${endpoint} failed (${res.status}): ${JSON.stringify(data.errors ?? data)}`,
    );
  }
  return data.result;
}

async function listApps() {
  const apps = await cf("/access/apps?per_page=100");
  return apps.filter((a) => (a.domain || "").startsWith(HOST));
}

async function upsertPublicBypassApp(domain, name) {
  const existing = (await listApps()).find((a) => a.domain === domain);
  const payload = {
    name,
    domain,
    type: "self_hosted",
    session_duration: "24h",
    policies: [{ id: PUBLIC_POLICY_ID, precedence: 1 }],
  };
  if (existing) {
    return cf(`/access/apps/${existing.id}`, { method: "PUT", body: payload });
  }
  return cf("/access/apps", { method: "POST", body: payload });
}

async function upsertEmailAccessApp(domain, name, emails) {
  const existing = (await listApps()).find((a) => a.domain === domain);
  const payload = {
    name,
    domain,
    type: "self_hosted",
    session_duration: "24h",
    policies: [
      {
        name: "Allow configured Cloudflare users",
        decision: "allow",
        precedence: 1,
        include: emails.map((email) => ({ email: { email } })),
      },
    ],
  };
  if (existing) {
    return cf(`/access/apps/${existing.id}`, { method: "PUT", body: payload });
  }
  return cf("/access/apps", { method: "POST", body: payload });
}

const cmd = process.argv[2] || "status";

if (cmd === "status") {
  const apps = await listApps();
  console.log(
    JSON.stringify(
      apps.map((a) => ({ id: a.id, name: a.name, domain: a.domain, aud: a.aud })),
      null,
      2,
    ),
  );
} else if (cmd === "setup-public") {
  const ogApp = await upsertPublicBypassApp(`${HOST}/og/*`, `${HOST}/og/* public (T3 OG cards)`);
  const rootApp = await upsertPublicBypassApp(HOST, `${HOST} public (T3 shared threads)`);
  console.log("Configured public bypass apps:", {
    og: { id: ogApp.id, domain: ogApp.domain },
    root: { id: rootApp.id, domain: rootApp.domain },
  });
} else if (cmd === "enable-auth-gate") {
  const emails = process.argv.slice(3);
  const allowList = emails.length > 0 ? emails : ["halfjew22@gmail.com"];
  const authApp = await upsertEmailAccessApp(
    `${HOST}/auth/cf`,
    `${HOST}/auth/cf (Cloudflare Access identity)`,
    allowList,
  );
  // Persist aud into ~/.t3-custom/threads-share/instant.json so JWT verification enforces exact aud!
  const cfgPath = CONFIG_PATH;
  if (NodeFS.existsSync(cfgPath) && authApp.aud) {
    const cfg = JSON.parse(NodeFS.readFileSync(cfgPath, "utf8"));
    cfg.cfAccessAud = authApp.aud;
    NodeFS.writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
    if (typeof process.getuid === "function") {
      NodeChildProcess.spawnSync(
        "launchctl",
        ["kickstart", "-k", `gui/${process.getuid()}/xyz.pisspoursoftware.threads-share`],
        { stdio: "inherit" },
      );
    }
  }
  console.log("Enabled Cloudflare Access identity gate on /auth/cf:", {
    id: authApp.id,
    domain: authApp.domain,
    aud: authApp.aud,
    emails: allowList,
  });
} else if (cmd === "enable-t3-gate") {
  const emails = process.argv.slice(3);
  const allowList = emails.length > 0 ? emails : ["halfjew22@gmail.com"];
  await upsertPublicBypassApp(`${HOST}/og/*`, `${HOST}/og/* public (T3 OG cards)`);
  const t3App = await upsertEmailAccessApp(
    `${HOST}/t3/*`,
    `${HOST}/t3/* (Cloudflare Access gated)`,
    allowList,
  );
  const cfgPath = CONFIG_PATH;
  if (NodeFS.existsSync(cfgPath) && t3App.aud) {
    const cfg = JSON.parse(NodeFS.readFileSync(cfgPath, "utf8"));
    cfg.cfAccessAud = t3App.aud;
    NodeFS.writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
    if (typeof process.getuid === "function") {
      NodeChildProcess.spawnSync(
        "launchctl",
        ["kickstart", "-k", `gui/${process.getuid()}/xyz.pisspoursoftware.threads-share`],
        { stdio: "inherit" },
      );
    }
  }
  console.log("Enabled Cloudflare Access gate on /t3/* (while /og/* stays public):", {
    id: t3App.id,
    domain: t3App.domain,
    aud: t3App.aud,
  });
} else {
  console.error(
    "Unknown command. Use: status | setup-public | enable-auth-gate [emails...] | enable-t3-gate [emails...]",
  );
  process.exit(1);
}
