import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ connect: vi.fn() }));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  peekPairingTokenFromUrl: () => null,
  stripPairingTokenFromUrl: () => undefined,
  submitServerAuthCredential: () => Promise.resolve(),
}));
vi.mock("../../hostedPairing", () => ({
  readHostedPairingRequest: () => ({ host: "backend.example.com", token: "one-time", label: "" }),
}));

import { HostedPairingRouteSurface } from "./PairingRouteSurface";

it("sends a link's pairing token only after the user confirms the backend", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await expect.element(screen.getByText("https://backend.example.com")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Add backend" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "backend.example.com",
      pairingCode: "one-time",
    }),
  );
});

it("asks to add a route when a hosted pairing link reaches an already-saved environment", async () => {
  const bigMac = EnvironmentId.make("env-big-mac");
  state.connect.mockReset();
  state.connect
    .mockResolvedValueOnce(
      AsyncResult.fail(
        new ConnectionBlockedError({
          reason: "configuration",
          detail: "Already saved.",
          existingEnvironment: { environmentId: bigMac, label: "Big Mac" },
        }),
      ),
    )
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await screen.getByRole("button", { name: "Add backend" }).click();
  await expect.element(screen.getByText("Add route to Big Mac?")).toBeVisible();
  expect(state.connect).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Add route" }).click();
  await vi.waitFor(() => expect(state.connect).toHaveBeenCalledTimes(2));
  expect(state.connect).toHaveBeenNthCalledWith(2, {
    host: "backend.example.com",
    pairingCode: "one-time",
    expectedEnvironmentId: bigMac,
  });
});
