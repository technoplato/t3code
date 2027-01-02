import { resolveMobileRequestDockPresentation } from "@t3tools/client-runtime/mobile-request-dock-layout";
import { createElement, isValidElement, type ReactElement } from "react";
import { describe, expect, it } from "vite-plus/test";

import {
  DOCK_FLOATING_INNER_LAYOUT,
  DOCK_FULLSCREEN_INNER_LAYOUT,
  DOCK_HIDDEN_BORDER_LAYOUT,
  DOCK_TOP_BORDER_LAYOUT,
  type DockedUserInputCollapseState,
  getRequestDockStyles,
  hasVisibleThreadStatusPills,
  isDockedUserInputCollapsed,
  renderRequestDockTray,
  type RequestDockTrayViewProps,
} from "./requestDockStyles.ts";
import type { Theme } from "../../ui/theme.ts";

function fakeTheme(overrides: Partial<Theme>): Theme {
  return {
    screen: "#ffffff",
    borderSubtle: "rgba(0, 0, 0, 0.12)",
    cardAlt: "#f6f5f2",
    border: "#d8d5ce",
    icon: "#1c1917",
    iconSubtle: "#78716c",
    ...overrides,
  } as Theme;
}

type TestLayout = Readonly<Record<string, unknown>>;

function FakeHostView(_props: RequestDockTrayViewProps<TestLayout, never>) {
  return null;
}

function FakeEditor() {
  return null;
}

function FakeQuestionCard(_props: { readonly collapsed: boolean }) {
  return null;
}

type TrayElement = ReactElement<RequestDockTrayViewProps<TestLayout, never>>;

function inspectTray(element: TrayElement) {
  expect(isValidElement(element)).toBe(true);
  expect(element.type).toBe(FakeHostView);
  expect(element.key).toBeNull();
  const children = element.props.children as ReadonlyArray<TrayElement>;
  expect(Array.isArray(children)).toBe(true);
  expect(children).toHaveLength(2);
  const [border, inner] = children;
  expect(border!.type).toBe(FakeHostView);
  expect(border!.key).toBeNull();
  expect(inner!.type).toBe(FakeHostView);
  expect(inner!.key).toBeNull();
  return { outer: element, border: border!, inner: inner! };
}

describe("getRequestDockStyles", () => {
  it("caches style objects per theme instance to avoid per-render allocation", () => {
    const light = fakeTheme({});
    const dark = fakeTheme({
      screen: "#0d0d10",
      cardAlt: "#17171c",
      border: "#2e2e36",
      borderSubtle: "rgba(255, 255, 255, 0.14)",
    });

    const first = getRequestDockStyles(light);
    const second = getRequestDockStyles(light);
    const darkStyles = getRequestDockStyles(dark);

    expect(second).toBe(first);
    expect(second.dockTray).toBe(first.dockTray);
    expect(second.unifiedCard).toBe(first.unifiedCard);
    expect(darkStyles).not.toBe(first);
    expect(first.dockTray.background).toBe("#ffffff");
    expect(darkStyles.dockTray.background).toBe("#0d0d10");
  });
});

describe("hasVisibleThreadStatusPills", () => {
  it("returns false when no agent pill, queue badge, or traversal control is visible", () => {
    expect(
      hasVisibleThreadStatusPills({
        hasAgentPill: false,
        queuedCount: 0,
        showLastRead: false,
        showStepButtons: false,
        hasTrailingAction: false,
      }),
    ).toBe(false);
  });

  it("returns true when any status pill or traversal control renders", () => {
    expect(hasVisibleThreadStatusPills({ hasAgentPill: true, queuedCount: 0 })).toBe(true);
    expect(hasVisibleThreadStatusPills({ hasAgentPill: false, queuedCount: 2 })).toBe(true);
    expect(
      hasVisibleThreadStatusPills({ hasAgentPill: false, queuedCount: 0, showLastRead: true }),
    ).toBe(true);
    expect(
      hasVisibleThreadStatusPills({ hasAgentPill: false, queuedCount: 0, showStepButtons: true }),
    ).toBe(true);
    expect(
      hasVisibleThreadStatusPills({
        hasAgentPill: false,
        queuedCount: 0,
        hasTrailingAction: true,
      }),
    ).toBe(true);
  });
});

describe("docked user-input collapse & tray tree stability", () => {
  it("collapses in 1 tap from single-source-of-truth dock state and resets for new request IDs", () => {
    const compute = (
      activeRequestId: string | null,
      collapseState: DockedUserInputCollapseState | null,
      isComposerFullscreen = false,
    ) => {
      const collapsed = isDockedUserInputCollapsed(activeRequestId, collapseState);
      const presentation = resolveMobileRequestDockPresentation({
        hasPendingApproval: false,
        hasPendingUserInput: activeRequestId !== null,
        isPendingUserInputCollapsed: collapsed,
        hasCaptainRequest: false,
        isCaptainRequestFolded: false,
        hasChildApprovals: false,
        isComposerFullscreen,
        viewportHeight: 852,
        topInset: 110,
        keyboardHeight: 0,
      });
      return {
        collapsed,
        opaque: presentation.showOpaqueTrayBackdrop && !isComposerFullscreen,
      };
    };

    // Initial expanded request shows the opaque docked tray.
    expect(compute("req-1", null)).toEqual({ collapsed: false, opaque: true });

    // Single tap collapses the card AND clears the opaque tray in one state transition.
    const afterOneTap: DockedUserInputCollapseState = { requestId: "req-1", collapsed: true };
    expect(compute("req-1", afterOneTap)).toEqual({ collapsed: true, opaque: false });

    // Re-expanding restores the opaque tray in one tap.
    expect(compute("req-1", { requestId: "req-1", collapsed: false })).toEqual({
      collapsed: false,
      opaque: true,
    });

    // A newly arriving request starts expanded even if the previous request ID was collapsed.
    expect(compute("req-2", afterOneTap)).toEqual({ collapsed: false, opaque: true });

    // Fullscreen temporarily hides the tray backdrop without losing collapse state.
    expect(compute("req-1", null, true)).toEqual({ collapsed: false, opaque: false });
  });

  it("keeps outer -> [border, inner] element tree invariant across opaque, collapse, and fullscreen transitions", () => {
    const dockStyles = getRequestDockStyles(fakeTheme({}));
    const renderDock = (opaque: boolean, collapsed: boolean, fullscreen = false) => {
      const body = [
        createElement(FakeQuestionCard, { key: "req-1", collapsed }),
        createElement(FakeEditor, { key: "editor" }),
      ];
      return inspectTray(
        renderRequestDockTray({
          ViewComponent: FakeHostView,
          dockStyles,
          opaque,
          outerLayout: opaque
            ? { position: "absolute", left: 0, right: 0, bottom: 0 }
            : { position: "absolute", left: 12, right: 12, bottom: 18 },
          innerLayout: opaque
            ? { paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 18, gap: 6 }
            : fullscreen
              ? DOCK_FULLSCREEN_INNER_LAYOUT
              : DOCK_FLOATING_INNER_LAYOUT,
          children: body,
        }),
      );
    };

    const expanded = renderDock(true, false);
    const collapsed = renderDock(false, true);
    const fullscreen = renderDock(false, false, true);
    const restored = renderDock(true, false);

    // Opaque styles toggle cleanly without altering tree depth or slot positions.
    expect(expanded.outer.props.style).toBe(dockStyles.dockTray);
    expect(expanded.border.props.layout).toBe(DOCK_TOP_BORDER_LAYOUT);
    expect(expanded.border.props.style).toBe(dockStyles.dockTopBorder);

    expect(collapsed.outer.props.style).toBeUndefined();
    expect(collapsed.border.props.layout).toBe(DOCK_HIDDEN_BORDER_LAYOUT);
    expect(collapsed.border.props.style).toBeUndefined();

    expect(fullscreen.outer.props.style).toBeUndefined();
    expect(fullscreen.inner.props.layout).toBe(DOCK_FULLSCREEN_INNER_LAYOUT);

    expect(restored.outer.props.style).toBe(dockStyles.dockTray);
    expect(restored.border.props.layout).toBe(DOCK_TOP_BORDER_LAYOUT);

    // Both card and editor remain in the exact same inner child slots across every transition.
    for (const tree of [expanded, collapsed, fullscreen, restored]) {
      const innerChildren = tree.inner.props.children as ReadonlyArray<ReactElement>;
      expect(innerChildren).toHaveLength(2);
      expect(innerChildren[0]!.type).toBe(FakeQuestionCard);
      expect(innerChildren[0]!.key).toBe("req-1");
      expect(innerChildren[1]!.type).toBe(FakeEditor);
      expect(innerChildren[1]!.key).toBe("editor");
    }
    const collapsedChildren = collapsed.inner.props.children as ReadonlyArray<
      ReactElement<{ readonly collapsed: boolean }>
    >;
    expect(collapsedChildren[0]!.props.collapsed).toBe(true);
  });
});
