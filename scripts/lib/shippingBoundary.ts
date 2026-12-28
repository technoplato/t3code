export const FORBIDDEN_TEST_MODULE_PATTERN =
  /(?:^|\/)(?:testkit|__tests__|testUtils)\/|\.(?:test|spec|testkit|test-support)(?:\.[cm]?[jt]sx?)?$/u;

export const FORBIDDEN_ON_SIDE_MODULE_PATTERN = /\.on(?:\.[cm]?[jt]sx?)?$/u;

export type ForbiddenShippingReason = "test_layer" | "on_side";

export function classifyForbiddenShippingModule(
  specifierOrPath: string,
): ForbiddenShippingReason | null {
  const clean = specifierOrPath.split(/[?#]/, 1)[0]?.replaceAll("\\", "/") ?? "";
  if (FORBIDDEN_ON_SIDE_MODULE_PATTERN.test(clean)) return "on_side";
  if (FORBIDDEN_TEST_MODULE_PATTERN.test(clean)) return "test_layer";
  return null;
}

export function formatForbiddenShippingError(
  specifierOrPath: string,
  reason: ForbiddenShippingReason,
  importer?: string,
): string {
  const label = reason === "on_side" ? "on-side" : "test/testkit";
  const from = importer ? ` (imported from ${importer})` : "";
  return `Shipping bundle refused ${label} module "${specifierOrPath}"${from}.`;
}

interface BundlerPluginContext {
  error(message: string): never;
}

/** Shared Rolldown / Vite plugin refusing both on-side and test-layer modules in shipping builds. */
export function createForbidShippingBoundaryPlugin(options?: {
  readonly applyBuildOnly?: boolean;
}) {
  return {
    name: "t3code:forbid-shipping-boundary",
    ...(options?.applyBuildOnly === true ? { apply: "build" as const } : {}),
    enforce: "pre" as const,
    resolveId(this: BundlerPluginContext, source: string, importer: string | undefined) {
      const reason = classifyForbiddenShippingModule(source);
      if (reason !== null) {
        this.error(formatForbiddenShippingError(source, reason, importer));
      }
      return null;
    },
    load(this: BundlerPluginContext, id: string) {
      const reason = classifyForbiddenShippingModule(id);
      if (reason !== null) {
        this.error(formatForbiddenShippingError(id, reason));
      }
      return null;
    },
  };
}
