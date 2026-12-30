import type { ScopedThreadRef } from "@t3tools/contracts/environment";

function buildThreadWindowPath(ref: ScopedThreadRef): string {
  return `/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export function canOpenThreadInNewWindow(): boolean {
  if (typeof window === "undefined") return false;
  return (
    typeof window.desktopBridge?.openWindow === "function" || typeof window.open === "function"
  );
}

export async function openNewAppWindow(): Promise<void> {
  if (typeof window.desktopBridge?.openWindow === "function") {
    await window.desktopBridge.openWindow();
    return;
  }
  window.open(new URL("/", window.location.href).toString(), "_blank", "noopener,noreferrer");
}

export async function openThreadInNewWindow(ref: ScopedThreadRef): Promise<void> {
  const path = buildThreadWindowPath(ref);
  if (typeof window.desktopBridge?.openWindow === "function") {
    await window.desktopBridge.openWindow({ path });
    return;
  }
  const target = new URL(window.location.href);
  target.pathname = path;
  target.search = "";
  target.hash = "";
  window.open(target.toString(), "_blank", "noopener,noreferrer");
}
