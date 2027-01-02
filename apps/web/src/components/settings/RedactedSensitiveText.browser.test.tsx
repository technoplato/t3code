import { entityMaskPresentation } from "@t3tools/client-runtime/entity-mask";
import { TANDEM_MASK_PUBLIC_VECTOR_KEY } from "@t3tools/shared/entityEmojiMask";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { EntityMaskBadge } from "../EntityMaskBadge";
import { RedactedSensitiveText } from "./RedactedSensitiveText";

describe("RedactedSensitiveText & EntityMaskBadge", () => {
  it("renders a 3-emoji avatar stack while hidden and toggles raw text on click", async () => {
    const email = "alice@acme.example";
    const expected = entityMaskPresentation(email);

    await using screen = await render(
      <RedactedSensitiveText
        value={email}
        ariaLabel="Toggle account email visibility"
        revealTooltip="Click to reveal email"
        hideTooltip="Click to hide email"
      />,
    );

    const button = screen.getByRole("button", { name: "Toggle account email visibility" });
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await expect.element(button).toHaveTextContent(expected.stack);
    await expect.element(button).not.toHaveTextContent(email);
    expect(button.element().textContent).not.toMatch(/redacted/iu);

    await userEvent.click(button);
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
    await expect.element(button).toHaveTextContent(email);

    await userEvent.click(button);
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await expect.element(button).toHaveTextContent(expected.stack);
  });

  it("renders EntityMaskBadge with deterministic accent hue and translated screen-reader label", async () => {
    const expected = entityMaskPresentation("Professor X", {
      salt: TANDEM_MASK_PUBLIC_VECTOR_KEY,
      dateUtc: "2027-01-04",
    });

    await using screen = await render(
      <EntityMaskBadge
        entityKey="Professor X"
        salt={TANDEM_MASK_PUBLIC_VECTOR_KEY}
        dateUtc="2027-01-04"
      />,
    );

    const img = screen.getByRole("img", { name: "Masked item" });
    await expect.element(img).toHaveTextContent(expected.stack);
    expect(img.element().getAttribute("style")).toContain(`--mask-hue: ${expected.hue}`);
  });
});
