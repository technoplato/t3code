import { parseActiveThreadPath } from "../keyboard/hardwareKeyboardCommands";

function contentFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const content = (request as { readonly content?: unknown }).content;
  return typeof content === "object" && content !== null
    ? (content as Record<string, unknown>)
    : null;
}

function dataFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  const content = contentFromNotificationResponse(response);
  const data = content?.data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function nestedBodyFromData(data: Record<string, unknown> | null): Record<string, unknown> | null {
  const body = data?.body;
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
}

function dedupeKeyFromNotificationResponse(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const identifier = (request as { readonly identifier?: unknown }).identifier;
  if (typeof identifier !== "string" || identifier.length === 0) {
    return null;
  }
  // APNs collapse IDs reuse `request.identifier` across later alerts for the same thread, so
  // include the delivery timestamp and action identifier to deduplicate only the same tap.
  const date = (notification as { readonly date?: unknown }).date;
  const datePart = typeof date === "number" || typeof date === "string" ? String(date) : "";
  const actionId = (response as { readonly actionIdentifier?: unknown }).actionIdentifier;
  const actionPart = typeof actionId === "string" ? actionId : "";
  return `${identifier}::${datePart}::${actionPart}`;
}

function encodeThreadDeepLink(input: {
  readonly environmentId: string;
  readonly threadId: string;
}): string | null {
  if (input.environmentId.length === 0 || input.threadId.length === 0) {
    return null;
  }
  try {
    return `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
  } catch {
    return null;
  }
}

function normalizeThreadDeepLink(value: string): string | null {
  if (
    value.trim() !== value ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return null;
  }

  const parts = value.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "threads") {
    return null;
  }

  try {
    return encodeThreadDeepLink({
      environmentId: decodeURIComponent(parts[2] ?? ""),
      threadId: decodeURIComponent(parts[3] ?? ""),
    });
  } catch {
    return null;
  }
}

/** Encoded like the links in alerts; navigation paths leave characters such as `:` plain. */
export function threadDeepLinkOnScreen(pathname: string): string | null {
  const thread = parseActiveThreadPath(pathname);
  return thread && encodeThreadDeepLink(thread);
}

export function extractAgentNotificationDeepLink(response: unknown): string | null {
  const content = contentFromNotificationResponse(response);
  const data = dataFromNotificationResponse(response);
  const body = nestedBodyFromData(data);

  for (const candidate of [data?.deepLink, body?.deepLink]) {
    if (typeof candidate === "string") {
      const normalizedDeepLink = normalizeThreadDeepLink(candidate);
      if (normalizedDeepLink) {
        return normalizedDeepLink;
      }
    }
  }

  for (const source of [data, body]) {
    const environmentId = source?.environmentId;
    const threadId = source?.threadId;
    if (typeof environmentId === "string" && typeof threadId === "string") {
      return encodeThreadDeepLink({ environmentId, threadId });
    }
  }

  const threadIdentifier = content?.threadIdentifier;
  if (typeof threadIdentifier === "string") {
    const slashIndex = threadIdentifier.indexOf("/");
    if (slashIndex > 0 && slashIndex < threadIdentifier.length - 1) {
      const environmentId = threadIdentifier.slice(0, slashIndex);
      const threadId = threadIdentifier.slice(slashIndex + 1);
      if (!threadId.includes("/")) {
        return encodeThreadDeepLink({ environmentId, threadId });
      }
    }
  }
  return null;
}

export function routeAgentNotificationResponseOnce(input: {
  readonly handledResponseIds: Set<string>;
  readonly response: unknown;
  readonly navigate: (deepLink: string) => void;
}): void {
  const responseKey = dedupeKeyFromNotificationResponse(input.response);
  if (responseKey && input.handledResponseIds.has(responseKey)) {
    return;
  }
  const deepLink = extractAgentNotificationDeepLink(input.response);
  if (deepLink) {
    input.navigate(deepLink);
  }
  if (responseKey) {
    input.handledResponseIds.add(responseKey);
  }
}
