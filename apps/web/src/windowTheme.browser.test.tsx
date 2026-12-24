import { expect, it } from "vite-plus/test";

import { render } from "../test/render";
import { setMainWindowThemeOverride } from "./hooks/useTheme";
import { useWindowTheme } from "./windowTheme";

function ThemeProbe() {
  const { themeId, source } = useWindowTheme();
  return <output>{`${source}:${themeId}`}</output>;
}

it("follows the main window's project theme after mounting", async () => {
  await using screen = await render(<ThemeProbe />);
  using _override = { [Symbol.dispose]: () => setMainWindowThemeOverride(null) };
  await expect.element(screen.getByRole("status")).toHaveTextContent("app:t3-code");

  setMainWindowThemeOverride({
    themeId: "scribe",
    appearance: "dark",
    source: "project",
    projectName: "Scribe",
    previewing: false,
  });
  await expect.element(screen.getByRole("status")).toHaveTextContent("project:scribe");
});
