import { IssueTrackerKind } from "@t3tools/contracts/issue";

export const PISSPOUR_KIND = IssueTrackerKind.make("pisspour");
export const PISSPOUR_HOST = "issues.pisspoursoftware.xyz";

/** `https://issues.pisspoursoftware.xyz/issues/<N>[/]` with optional query or hash. */
export function parsePisspourIssueUrl(url: URL) {
  if (url.protocol !== "https:" || url.host.toLowerCase() !== PISSPOUR_HOST) return null;
  const segments = url.pathname.replace(/\/+$/, "").split("/");
  if (segments.length !== 3) return null;
  const [, resource, key] = segments;
  if (resource !== "issues" || key === undefined || !/^[1-9][0-9]*$/.test(key)) return null;
  return { host: PISSPOUR_HOST, workspace: PISSPOUR_HOST, scope: "issues", key };
}
