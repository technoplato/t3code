import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { isIdentifier, unwrapExpression } from "../utils.ts";

const FORBIDDEN_TEST_SPECIFIER =
  /(?:^|\/)(?:testkit|__tests__|testUtils)\/|\.(?:test|spec|testkit|test-support)(?:\.[cm]?[jt]sx?)?$/u;

const FORBIDDEN_ON_SIDE_SPECIFIER = /\.on(?:\.[cm]?[jt]sx?)?$/u;

const TEST_IMPORT_MESSAGE =
  "Shipping files must not import or re-export test, testkit, or __tests__ modules.";

const ON_SIDE_IMPORT_MESSAGE =
  "Shipping files must not import or re-export on-side (.on.*) modules.";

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

const forbiddenMessage = (source: Option.Option<string>): string | null => {
  if (Option.isNone(source)) return null;
  const normalized = source.value.replaceAll("\\", "/");
  if (FORBIDDEN_ON_SIDE_SPECIFIER.test(normalized)) return ON_SIDE_IMPORT_MESSAGE;
  if (FORBIDDEN_TEST_SPECIFIER.test(normalized)) return TEST_IMPORT_MESSAGE;
  return null;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow importing test/testkit modules or on-side (.on.*) modules from shipping code.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const message = forbiddenMessage(literalString(node.source));
        if (message !== null) {
          context.report({ node, message });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null || node.exportKind === "type") return;
        const message = forbiddenMessage(literalString(node.source));
        if (message !== null) {
          context.report({ node, message });
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type") return;
        const message = forbiddenMessage(literalString(node.source));
        if (message !== null) {
          context.report({ node, message });
        }
      },
      ImportExpression(node) {
        const message = forbiddenMessage(literalString(node.source));
        if (message !== null) {
          context.report({ node, message });
        }
      },
      CallExpression(node) {
        if (isIdentifier(unwrapExpression(node.callee), "require") && node.arguments.length === 1) {
          const message = forbiddenMessage(literalString(node.arguments[0]));
          if (message !== null) {
            context.report({ node, message });
          }
        }
      },
    };
  },
});
