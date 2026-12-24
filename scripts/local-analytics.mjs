#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

function parseFlagValue(args, flag) {
  const index = args.indexOf(flag);
  if (index === -1) return "";
  const next = args[index + 1];
  return next && !next.startsWith("-") ? next : "";
}

function increment(map, key, by = 1) {
  const label = key && String(key).trim() ? String(key).trim() : "(unknown)";
  map.set(label, (map.get(label) ?? 0) + by);
}

function sortedEntries(map, limit = 15) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

function printSection(title, entries) {
  console.log(`\n=== ${title} ===`);
  if (entries.length === 0) {
    console.log("  (none yet)");
    return;
  }
  const width = Math.max(...entries.map(([k]) => k.length), 12);
  for (const [key, value] of entries) {
    console.log(`  ${key.padEnd(width)}  ${value}`);
  }
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const rawDays = parseFlagValue(args, "--days");
const days = rawDays ? Math.max(1, Number.parseInt(rawDays, 10) || 30) : 30;
const analyticsDir =
  parseFlagValue(args, "--dir") ||
  NodePath.join(NodeOS.homedir(), ".t3-custom", "userdata", "analytics");

if (!NodeFS.existsSync(analyticsDir)) {
  if (asJson) {
    console.log(JSON.stringify({ analyticsDir, totalEvents: 0, files: [] }, null, 2));
  } else {
    console.log(`No local analytics files yet at ${analyticsDir}`);
  }
  process.exit(0);
}

const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
const files = NodeFS.readdirSync(analyticsDir)
  .filter((name) => /^events-\d{4}-\d{2}-\d{2}\.ndjson$/.test(name))
  .sort();

const byHost = new Map();
const byDevice = new Map();
const bySurface = new Map();
const byEvent = new Map();
const byFeature = new Map();
const byProvider = new Map();
const byModel = new Map();
const byConnection = new Map();
const byHourLocal = new Map();
let totalEvents = 0;
let totalSessions = 0;
let totalSessionSeconds = 0;
let earliest = null;
let latest = null;

for (const file of files) {
  const fullPath = NodePath.join(analyticsDir, file);
  const lines = NodeFS.readFileSync(fullPath, "utf8").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(String(row.capturedAt ?? ""));
    if (Number.isFinite(ts) && ts < cutoffMs) continue;
    totalEvents += 1;
    if (row.capturedAt) {
      if (!earliest || row.capturedAt < earliest) earliest = row.capturedAt;
      if (!latest || row.capturedAt > latest) latest = row.capturedAt;
    }
    if (Number.isFinite(ts)) {
      const hour = String(new Date(ts).getHours()).padStart(2, "0") + ":00";
      increment(byHourLocal, hour);
    }

    increment(byHost, row.sourceHost);
    increment(byEvent, row.event);

    const props = row.properties && typeof row.properties === "object" ? row.properties : {};
    if (props.surface) increment(bySurface, props.surface);
    if (props.deviceModel || props.clientDeviceModel || props.clientOs) {
      const deviceLabel = [
        props.deviceModel || props.clientDeviceModel || props.clientDeviceType || props.surface,
        props.clientOs ? `(${props.clientOs})` : "",
      ]
        .filter(Boolean)
        .join(" ");
      increment(byDevice, deviceLabel);
    }
    if (props.connectionMethod) increment(byConnection, props.connectionMethod);
    if (props.feature) {
      const feat = props.variant ? `${props.feature}:${props.variant}` : props.feature;
      increment(byFeature, feat);
    }
    if (props.provider) increment(byProvider, props.provider);
    if (props.model) increment(byModel, props.model);
    if (row.event === "client.disconnected" && typeof props.durationSeconds === "number") {
      totalSessions += 1;
      totalSessionSeconds += props.durationSeconds;
    }
  }
}

const summary = {
  analyticsDir,
  days,
  files: files.length,
  totalEvents,
  earliest,
  latest,
  sessions: {
    count: totalSessions,
    totalMinutes: Math.round(totalSessionSeconds / 60),
    avgMinutes: totalSessions > 0 ? Math.round(totalSessionSeconds / totalSessions / 60) : 0,
  },
  byHost: Object.fromEntries(sortedEntries(byHost, 20)),
  byDevice: Object.fromEntries(sortedEntries(byDevice, 20)),
  bySurface: Object.fromEntries(sortedEntries(bySurface, 10)),
  byConnection: Object.fromEntries(sortedEntries(byConnection, 10)),
  byEvent: Object.fromEntries(sortedEntries(byEvent, 25)),
  byFeature: Object.fromEntries(sortedEntries(byFeature, 25)),
  byProvider: Object.fromEntries(sortedEntries(byProvider, 15)),
  byModel: Object.fromEntries(sortedEntries(byModel, 20)),
  byHourLocal: Object.fromEntries(
    [...byHourLocal.entries()].sort((a, b) => a[0].localeCompare(b[0])),
  ),
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`T3 Code Custom Local Analytics (${analyticsDir})`);
  console.log(
    `Window: last ${days}d | Files: ${files.length} | Events: ${totalEvents} | Range: ${earliest ?? "-"} -> ${latest ?? "-"}`,
  );
  if (totalSessions > 0) {
    console.log(
      `Sessions: ${totalSessions} | Total: ${summary.sessions.totalMinutes} min | Avg: ${summary.sessions.avgMinutes} min`,
    );
  }
  printSection("By Mac Host", sortedEntries(byHost, 10));
  printSection("By Client Device", sortedEntries(byDevice, 15));
  printSection("By Surface", sortedEntries(bySurface, 10));
  printSection("By Connection Method", sortedEntries(byConnection, 10));
  printSection("By Event", sortedEntries(byEvent, 20));
  printSection("Top Features", sortedEntries(byFeature, 20));
  printSection("By Provider", sortedEntries(byProvider, 15));
  printSection("Top Models", sortedEntries(byModel, 15));
  printSection(
    "Activity by Local Hour",
    [...byHourLocal.entries()].sort((a, b) => a[0].localeCompare(b[0])),
  );
}
