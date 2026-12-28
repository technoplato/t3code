import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, isIdentifier, unwrapExpression } from "../utils.ts";

const FORBIDDEN_TEST_SPECIFIER =
  /(?:^|\/)(?:testkit|__tests__|testUtils)\/|\.(?:test|spec|testkit|test-support)(?:\.[cm]?[jt]sx?)?$/u;

const FORBIDDEN_ALWAYS_LOOKUPS = new Set([
  "GoldStandardBuildGate",
  "withGoldStandardClientBuildEnabled",
]);

const FORBIDDEN_GATE_LOOKUPS = new Set([
  "GoldStandardBuildGate",
  "layerTest",
  "withGoldStandardClientBuildEnabled",
]);

const TEST_IMPORT_MESSAGE =
  "Shipping files must not import or re-export test, testkit, or __tests__ modules.";

const GATE_LOOKUP_MESSAGE =
  "Shipping files must not probe or reference Gold Standard test-only build gate overrides.";

const literalString = (node: unknown): Option.Option<string> =>
  Option.flatMap(unwrapExpression(node), (expression) => {
    if (expression.type === "Literal" && typeof expression.value === "string") {
      return Option.some(expression.value);
    }
    if (expression.type === "TemplateLiteral" && expression.expressions.length === 0) {
      return Option.fromNullishOr(expression.quasis[0]?.value.cooked);
    }
    return Option.none();
  });

const isForbiddenSpecifier = (source: Option.Option<string>) =>
  Option.isSome(source) && FORBIDDEN_TEST_SPECIFIER.test(source.value.replaceAll("\\", "/"));

const isGateNamespaceName = (source: Option.Option<string>) =>
  Option.isSome(source) &&
  /(?:GoldStandardGate|goldStandardBuildGate|goldStandardClientBuildGate)(?:\.[cm]?[jt]s)?$/u.test(
    source.value.replaceAll("\\", "/"),
  );

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow importing test/testkit modules or probing Gold Standard test-only gates from shipping code.",
    },
  },
  create(context) {
    const gateNamespaces = new Set<string>();
    let importedGateModule = false;
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const source = literalString(node.source);
        if (isForbiddenSpecifier(source)) {
          context.report({ node, message: TEST_IMPORT_MESSAGE });
          return;
        }
        if (isGateNamespaceName(source)) {
          importedGateModule = true;
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportNamespaceSpecifier") {
              gateNamespaces.add(specifier.local.name);
            } else if (
              specifier.type === "ImportSpecifier" &&
              specifier.importKind !== "type" &&
              FORBIDDEN_GATE_LOOKUPS.has(
                Option.getOrElse(getPropertyName(specifier.imported), () => ""),
              )
            ) {
              context.report({ node: specifier, message: GATE_LOOKUP_MESSAGE });
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null || node.exportKind === "type") return;
        if (isForbiddenSpecifier(literalString(node.source))) {
          context.report({ node, message: TEST_IMPORT_MESSAGE });
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type") return;
        if (isForbiddenSpecifier(literalString(node.source))) {
          context.report({ node, message: TEST_IMPORT_MESSAGE });
        }
      },
      ImportExpression(node) {
        const source = literalString(node.source);
        if (isForbiddenSpecifier(source)) {
          context.report({ node, message: TEST_IMPORT_MESSAGE });
          return;
        }
        if (isGateNamespaceName(source)) {
          importedGateModule = true;
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier" || node.init === null) return;
        const init = unwrapExpression(node.init);
        if (
          Option.isSome(init) &&
          init.value.type === "Identifier" &&
          gateNamespaces.has(init.value.name)
        ) {
          gateNamespaces.add(node.id.name);
        }
      },
      ForInStatement(node) {
        const right = unwrapExpression(node.right);
        if (
          Option.isSome(right) &&
          right.value.type === "Identifier" &&
          gateNamespaces.has(right.value.name)
        ) {
          context.report({ node, message: GATE_LOOKUP_MESSAGE });
        }
      },
      MemberExpression(node) {
        if (node.computed) {
          const obj = unwrapExpression(node.object);
          if (
            Option.isSome(obj) &&
            obj.value.type === "Identifier" &&
            gateNamespaces.has(obj.value.name)
          ) {
            context.report({ node, message: GATE_LOOKUP_MESSAGE });
            return;
          }
        }
        const propertyName = Option.getOrUndefined(getPropertyName(node.property));
        if (propertyName === undefined) return;
        if (FORBIDDEN_ALWAYS_LOOKUPS.has(propertyName)) {
          context.report({ node, message: GATE_LOOKUP_MESSAGE });
          return;
        }
        if (propertyName === "layerTest" && importedGateModule) {
          context.report({ node, message: GATE_LOOKUP_MESSAGE });
        }
      },
      CallExpression(node) {
        if (
          isIdentifier(unwrapExpression(node.callee), "require") &&
          node.arguments.length === 1 &&
          isForbiddenSpecifier(literalString(node.arguments[0]))
        ) {
          context.report({ node, message: TEST_IMPORT_MESSAGE });
          return;
        }
        if (node.callee.type === "MemberExpression" && node.arguments.length >= 1) {
          const obj = unwrapExpression(node.callee.object);
          const method = Option.getOrUndefined(getPropertyName(node.callee.property));
          const arg = unwrapExpression(node.arguments[0]);
          const isGateProbe =
            (isIdentifier(obj, "Object") &&
              (method === "values" ||
                method === "entries" ||
                method === "keys" ||
                method === "getOwnPropertyNames")) ||
            (isIdentifier(obj, "Reflect") && method === "ownKeys");
          if (
            isGateProbe &&
            Option.isSome(arg) &&
            arg.value.type === "Identifier" &&
            gateNamespaces.has(arg.value.name)
          ) {
            context.report({ node, message: GATE_LOOKUP_MESSAGE });
          }
        }
      },
    };
  },
});
