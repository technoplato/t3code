import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export type CoreInteractionMode = "default" | "plan";

export const ExtraInteractionMode = Schema.String.pipe(Schema.brand("ExtraInteractionMode"));
export type ExtraInteractionMode = typeof ExtraInteractionMode.Type;

export type ProviderInteractionMode = CoreInteractionMode | ExtraInteractionMode;

export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = "default";

export interface InteractionModeDefinition {
  readonly value: ProviderInteractionMode;
  readonly rank: number;
  readonly inheritedByChildren: boolean;
  readonly allowedInPiSession: boolean;
}

export interface InteractionModesSeam {
  readonly offered: ReadonlyArray<InteractionModeDefinition>;
}

export function makeInteractionModePolicy(seam: InteractionModesSeam) {
  const byValue = new Map<string, InteractionModeDefinition>(
    seam.offered.map((definition) => [definition.value, definition]),
  );
  const offeredValues: ReadonlyArray<ProviderInteractionMode> = seam.offered.map(
    (definition) => definition.value,
  );
  const allowedPiModes: ReadonlyArray<ProviderInteractionMode> = seam.offered
    .filter((definition) => definition.allowedInPiSession)
    .map((definition) => definition.value);
  const expectedLabel = offeredValues.map((value) => JSON.stringify(value)).join(" | ");
  const expectedMessage = `Expected ${expectedLabel}`;

  const isOfferedMode = (value: unknown): value is ProviderInteractionMode =>
    typeof value === "string" && byValue.has(value);

  const OfferedMode = Schema.declare(isOfferedMode, {
    expected: expectedLabel,
  });

  const InputString = Schema.Json.annotate({ message: expectedMessage }).check(
    Schema.makeFilter((value): value is string => typeof value === "string", {
      expected: expectedLabel,
      toJsonSchema: () => ({ type: "string", enum: [...offeredValues] }),
    }),
  );

  const schema = InputString.pipe(
    Schema.decodeTo(
      OfferedMode,
      SchemaTransformation.transform({
        decode: (value): ProviderInteractionMode =>
          (typeof value === "string" ? byValue.get(value)?.value : undefined) ??
          DEFAULT_PROVIDER_INTERACTION_MODE,
        encode: (value) => value,
      }),
    ),
  );

  const defaultRank = byValue.get(DEFAULT_PROVIDER_INTERACTION_MODE)?.rank ?? 1;

  const interactionModeRank = (mode: ProviderInteractionMode): number =>
    byValue.get(mode)?.rank ?? defaultRank;

  const isExecutableInteractionMode = (mode: ProviderInteractionMode): boolean =>
    interactionModeRank(mode) >= defaultRank;

  const isInheritedByChildren = (mode: ProviderInteractionMode): boolean =>
    byValue.get(mode)?.inheritedByChildren ?? true;

  return {
    schema,
    offeredValues,
    allowedPiModes,
    isOfferedMode,
    interactionModeRank,
    isExecutableInteractionMode,
    isInheritedByChildren,
  };
}
