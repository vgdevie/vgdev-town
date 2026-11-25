import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "../../..");
const sourcePath = resolve(repositoryRoot, "packages/shared/constants.ts");
const outputPaths = [
  resolve(repositoryRoot, "packages/sim-core/src/constants.rs"),
  resolve(repositoryRoot, "packages/map-core/src/constants.rs"),
  resolve(repositoryRoot, "packages/world-format/src/constants.rs"),
];
const generatedHeader =
  "// Generated from packages/shared/constants.ts. Do not edit by hand.\n\n";

function assertIdentifier(name) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
    throw new Error(`Unsupported constant name: ${name}`);
  }
}

function toSnakeCase(name) {
  assertIdentifier(name);
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function getPropertyName(property) {
  if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
    throw new Error("Constants must use plain identifier properties.");
  }
  return property.name.text;
}

function unwrapExpression(expression) {
  let current = expression;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

function findConstantsObject(sourceText) {
  const sourceFile = ts.createSourceFile(
    sourcePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declaration = sourceFile.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find(
      (candidate) =>
        ts.isIdentifier(candidate.name) &&
        candidate.name.text === "GAME_CONSTANTS",
    );

  if (!declaration?.initializer) {
    throw new Error(
      "Could not find GAME_CONSTANTS in packages/shared/constants.ts.",
    );
  }

  const initializer = unwrapExpression(declaration.initializer);
  if (!ts.isObjectLiteralExpression(initializer)) {
    throw new Error("GAME_CONSTANTS must be an object literal.");
  }
  return initializer;
}

function parseNumericLiteral(expression) {
  if (!ts.isNumericLiteral(expression)) {
    throw new Error("Constants may only contain numeric literals.");
  }
  const value = Number(expression.text);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric constant: ${expression.text}`);
  }
  return value;
}

function renderNumber(name, expression, indentation) {
  const value = parseNumericLiteral(expression);
  const isInteger = Number.isInteger(value);
  const rustType = isInteger ? "i32" : "f64";
  const constantName = toSnakeCase(name).toUpperCase();
  return `${indentation}pub const ${constantName}: ${rustType} = ${String(value)};`;
}

function renderArray(name, expression, indentation) {
  if (
    !ts.isArrayLiteralExpression(expression) ||
    expression.elements.length === 0
  ) {
    throw new Error(
      `Array constant ${name} must be a non-empty numeric array.`,
    );
  }
  const values = expression.elements.map(parseNumericLiteral);
  const rustType = values.every(Number.isInteger) ? "i32" : "f64";
  const constantName = toSnakeCase(name).toUpperCase();
  const renderedValues = values
    .map((value) =>
      rustType === "f64" && Number.isInteger(value)
        ? `${value}.0`
        : String(value),
    )
    .join(", ");
  return `${indentation}pub const ${constantName}: [${rustType}; ${values.length}] = [${renderedValues}];`;
}

function renderModule(objectLiteral, indentation = "") {
  const lines = [];
  for (const property of objectLiteral.properties) {
    if (indentation === "" && lines.length > 0) {
      lines.push("");
    }
    const name = getPropertyName(property);
    const value = property.initializer;
    if (ts.isObjectLiteralExpression(value)) {
      const moduleName = toSnakeCase(name);
      lines.push(`${indentation}pub mod ${moduleName} {`);
      lines.push(...renderModule(value, `${indentation}    `));
      lines.push(`${indentation}}`);
    } else if (ts.isArrayLiteralExpression(value)) {
      lines.push(renderArray(name, value, indentation));
    } else {
      lines.push(renderNumber(name, value, indentation));
    }
  }
  return lines;
}

const sourceText = readFileSync(sourcePath, "utf8");
const constantsObject = findConstantsObject(sourceText);
const generatedText = `${generatedHeader}${renderModule(constantsObject).join("\n")}\n`;
const checkOnly = process.argv.includes("--check");
const unknownArguments = process.argv
  .slice(2)
  .filter((argument) => argument !== "--check");
if (unknownArguments.length > 0) {
  throw new Error(`Unknown arguments: ${unknownArguments.join(", ")}`);
}

let isOutOfDate = false;
for (const outputPath of outputPaths) {
  if (checkOnly) {
    const relativePath = relative(repositoryRoot, outputPath);
    const actualText = existsSync(outputPath)
      ? readFileSync(outputPath, "utf8").replace(/\r\n/g, "\n")
      : "";
    if (actualText !== generatedText) {
      console.error(`${relativePath} is out of date; run "pnpm codegen".`);
      isOutOfDate = true;
    }
  } else {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, generatedText, "utf8");
    console.log(`Generated ${relative(repositoryRoot, outputPath)}`);
  }
}

if (checkOnly && isOutOfDate) {
  process.exitCode = 1;
} else if (checkOnly) {
  console.log("Generated Rust constants are up to date.");
}
