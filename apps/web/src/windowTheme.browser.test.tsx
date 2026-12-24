import { expect, it } from "vite-plus/test";

import { act, render } from "../test/render";
import { setMainWindowThemeOverride } from "./hooks/useTheme";
import { useWindowTheme } from "./windowTheme";

function WindowTheme() {
  const { themeId, appearance, source } = useWindowTheme();
  return <output>{`${themeId} ${appearance} ${source}`}</output>;
}

it("follows the main window's project theme after mounting", async () => {
  await using screen = await render(<WindowTheme />);
  using _override = { [Symbol.dispose]: () => setMainWindowThemeOverride(null) };
  await expect.element(screen.getByRole("status")).toHaveTextContent("t3-code light app");

  await act(() =>
    setMainWindowThemeOverride({
      themeId: "scribe",
      appearance: "dark",
      source: "project",
      projectName: "Scribe",
      previewing: false,
    }),
  );
  await expect.element(screen.getByRole("status")).toHaveTextContent("scribe dark project");

  await act(() => setMainWindowThemeOverride(null));
  await expect.element(screen.getByRole("status")).toHaveTextContent("t3-code light app");
});
