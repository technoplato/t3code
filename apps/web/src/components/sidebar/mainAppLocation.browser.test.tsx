import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useLocation, type AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  THREAD_NAVIGATION_HISTORY_STORAGE_KEY,
  useRecordThreadVisit,
  type ThreadVisit,
} from "../../threadNavigationHistory";
import {
  isAppModalPage,
  startMainAppLocationTracking,
  useCloseAppModal,
  useNavigateToMainApp,
} from "./mainAppLocation";

const THREAD_PATH = "/environment-one/thread-one";

function ReturnControls() {
  const closeAppModal = useCloseAppModal();
  const navigateToMainApp = useNavigateToMainApp();
  return (
    <>
      <button type="button" onClick={() => void closeAppModal()}>
        Close modal
      </button>
      <button type="button" onClick={() => void navigateToMainApp()}>
        Back to app
      </button>
    </>
  );
}

// Records the route's thread as the thread view does; the test router has no thread params.
function VisitRecorder() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const [environmentId, threadId] = pathname.split("/").slice(1);
  useRecordThreadVisit(
    environmentId && threadId && !isAppModalPage(pathname)
      ? {
          environmentId: EnvironmentId.make(environmentId),
          threadId: ThreadId.make(threadId),
          projectId: ProjectId.make("project-one"),
          title: threadId,
        }
      : null,
    true,
  );
  return null;
}

function storedVisits(): ReadonlyArray<ThreadVisit> {
  return JSON.parse(localStorage.getItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY) ?? "[]");
}

// The tracker records on onResolved, which the router emits only once React commits the page.
async function settled(router: AnyRouter, navigation: Promise<void>) {
  await navigation;
  await vi.waitFor(() =>
    expect(router.state.resolvedLocation?.href).toBe(router.state.location.href),
  );
}

describe("main app return location", () => {
  it("closes Usage without leaving the current document when the app started with history", async () => {
    await using screen = await render(<ReturnControls />, { router: "/" });
    const router = screen.router!;
    await settled(router, router.navigate({ href: THREAD_PATH }));
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    using go = vi.spyOn(router.history, "go");

    await settled(router, router.navigate({ href: "/usage" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
    // Only the thread's own entry, never the entry before this document.
    expect(go.mock.calls).toEqual([[-1]]);
  });

  // Client navigation drops the trailing slash; only a page load keeps it in the pathname.
  it("closes Usage loaded at its trailing-slash URL", async () => {
    await using screen = await render(<ReturnControls />, { router: "/usage/" });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).not.toMatch(/^\/usage\/?$/));
  });

  it("does not return Back to a utility page loaded at its trailing-slash URL", async () => {
    await using screen = await render(<ReturnControls />, { router: "/workflows/" });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    await settled(router, router.navigate({ href: "/pull-requests" }));

    await userEvent.click(screen.getByRole("button", { name: "Back to app" }));
    await vi.waitFor(() => expect(router.state.location.pathname).not.toBe("/pull-requests"));
    expect(router.state.location.pathname).not.toMatch(/^\/workflows\/?$/);
  });

  it("closes Settings opened over agent sign-in approval to the page before it", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/approve-agent" }));
    await settled(router, router.navigate({ href: "/settings/general" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  });

  it("closes Settings to the page before it after Back from the Settings project importer", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: "/welcome#projects:environment-one" }));
    // The importer's Back, as the /welcome route wires it.
    await settled(router, router.navigate({ to: "/settings/projects", replace: true }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  });

  it("closes Settings to the page before it after history back from the Settings project importer", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: "/welcome#projects:environment-one" }));
    router.history.back();
    await vi.waitFor(() =>
      expect(router.state.resolvedLocation?.pathname).toBe("/settings/projects"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
  });

  it("leaves no stop on Settings for history back after Start from the Settings importer", async () => {
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/about" }));
    await settled(router, router.navigate({ href: "/welcome#agents:environment-one" }));
    // The importer's Start, as the /welcome route's onDone wires it.
    await settled(router, router.navigate({ to: "/", replace: true }));
    router.history.back();
    await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(THREAD_PATH));
  });

  it("closes Settings after Back from a project importer that has no page before it", async () => {
    await using screen = await render(<ReturnControls />, {
      router: "/welcome#projects:environment-one",
    });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ to: "/settings/projects", replace: true }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("closes Settings opened over the Settings project importer back to the importer", async () => {
    const importerHref = "/welcome#projects:environment-one";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: "/settings/projects" }));
    await settled(router, router.navigate({ href: importerHref }));
    await settled(router, router.navigate({ href: "/settings/providers" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.href).toBe(importerHref));
  });

  it("leaves no stop on Settings for history back after it closes", async () => {
    const otherThreadPath = "/environment-one/thread-two";
    await using screen = await render(<ReturnControls />, { router: THREAD_PATH });
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };

    await settled(router, router.navigate({ href: otherThreadPath }));
    await settled(router, router.navigate({ href: "/settings/general" }));
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));

    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    router.history.back();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(THREAD_PATH));
    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
    router.history.forward();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(otherThreadPath));
  });

  it("does not count the thread that closing Settings steps back over as a visit", async () => {
    const threadTwoPath = "/environment-one/thread-two";
    const visitedThreads = () => storedVisits().map((visit) => visit.threadId);
    localStorage.removeItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY);
    using _history = {
      [Symbol.dispose]: () => localStorage.removeItem(THREAD_NAVIGATION_HISTORY_STORAGE_KEY),
    };
    await using screen = await render(
      <>
        <VisitRecorder />
        <ReturnControls />
      </>,
      { router: THREAD_PATH },
    );
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    await vi.waitFor(() => expect(visitedThreads()).toEqual(["thread-one"]));
    await settled(router, router.navigate({ href: threadTwoPath }));
    await vi.waitFor(() => expect(visitedThreads()).toEqual(["thread-two", "thread-one"]));
    const beforeSettings = storedVisits();

    await settled(router, router.navigate({ href: "/settings/general" }));
    using go = vi.spyOn(router.history, "go");
    await userEvent.click(screen.getByRole("button", { name: "Close modal" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(threadTwoPath));
    // Closing went back to thread one's entry on its way to thread two.
    expect(go).toHaveBeenCalledExactlyOnceWith(-2);

    // A visit that starts later is recorded later, so by then thread one's would have been too.
    await settled(router, router.navigate({ href: "/environment-one/thread-three" }));
    await vi.waitFor(() => expect(visitedThreads()[0]).toBe("thread-three"));
    expect(storedVisits().slice(1)).toEqual(beforeSettings);
  });
});
