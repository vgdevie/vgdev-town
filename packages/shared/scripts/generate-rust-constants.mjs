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
const roadProfileOutputPath = resolve(
  repositoryRoot,
  "assets/roads/profiles.json",
);
const buildingValidationOutputPath = resolve(
  repositoryRoot,
  "packages/shared/generated/building-validation-constants.json",
);
const generatedHeader =
  "//! Rust mirror of the shared game constants.\n// Generated from packages/shared/constants.ts. Do not edit by hand.\n\n";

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

function findProperty(objectLiteral, name) {
  const property = objectLiteral.properties.find(
    (candidate) =>
      ts.isPropertyAssignment(candidate) &&
      ts.isIdentifier(candidate.name) &&
      candidate.name.text === name,
  );
  if (
    !property?.initializer ||
    !ts.isObjectLiteralExpression(property.initializer)
  ) {
    throw new Error(`Could not find object property ${name}.`);
  }
  return property.initializer;
}

function toJsonValue(expression) {
  if (
    ts.isNumericLiteral(expression) ||
    ts.isPrefixUnaryExpression(expression)
  ) {
    return parseNumericLiteral(expression);
  }
  if (expression.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expression.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(expression)) {
    return expression.elements.map(toJsonValue);
  }
  if (!ts.isObjectLiteralExpression(expression)) {
    throw new Error(
      "Constant data may contain only numbers, booleans, arrays, and objects.",
    );
  }
  return Object.fromEntries(
    expression.properties.map((property) => {
      const name = getPropertyName(property);
      if (!property.initializer) {
        throw new Error(`Missing value for constant ${name}.`);
      }
      return [name, toJsonValue(property.initializer)];
    }),
  );
}

function parseNumericLiteral(expression) {
  if (
    ts.isPrefixUnaryExpression(expression) &&
    expression.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expression.operand)
  ) {
    return -parseNumericLiteral(expression.operand);
  }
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
  const rustValue =
    value === Math.PI * 2 ? "std::f64::consts::TAU" : String(value);
  return `${indentation}pub const ${constantName}: ${rustType} = ${rustValue};`;
}

function renderBoolean(name, expression, indentation) {
  if (
    expression.kind !== ts.SyntaxKind.TrueKeyword &&
    expression.kind !== ts.SyntaxKind.FalseKeyword
  ) {
    throw new Error(`Boolean constant ${name} must be a boolean literal.`);
  }
  const constantName = toSnakeCase(name).toUpperCase();
  const value = expression.kind === ts.SyntaxKind.TrueKeyword;
  return `${indentation}pub const ${constantName}: bool = ${value};`;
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
  const declaration = `${indentation}pub const ${constantName}: [${rustType}; ${values.length}] = [${renderedValues}];`;
  if (declaration.length <= 100) return declaration;
  const initializer = `${indentation}    [${renderedValues}];`;
  const attribute =
    initializer.length > 100 ? `${indentation}#[rustfmt::skip]\n` : "";
  return `${attribute}${indentation}pub const ${constantName}: [${rustType}; ${values.length}] =\n${initializer}`;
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
    } else if (
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.FalseKeyword
    ) {
      lines.push(renderBoolean(name, value, indentation));
    } else {
      lines.push(renderNumber(name, value, indentation));
    }
  }
  return lines;
}

const sourceText = readFileSync(sourcePath, "utf8");
const constantsObject = findConstantsObject(sourceText);
const generatedText = `${generatedHeader}${renderModule(constantsObject).join("\n")}\n`;
const roadsObject = findProperty(constantsObject, "roads");
const profileObject = findProperty(roadsObject, "profiles");
const buildingValidationConstants = {
  building: toJsonValue(findProperty(constantsObject, "building")),
  grid: {
    texturePixelsPerTile: toJsonValue(
      findProperty(constantsObject, "grid").properties.find(
        (property) =>
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "texturePixelsPerTile",
      ).initializer,
    ),
  },
  palette: {
    coreColorCount: toJsonValue(
      findProperty(constantsObject, "palette").properties.find(
        (property) =>
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "coreColorCount",
      ).initializer,
    ),
  },
};
const profileIds = {
  dirt: "dirt",
  street: "street",
  streetOneway: "street_oneway",
  regional: "regional",
  transit: "transit",
  transitOneway: "transit_oneway",
  highway: "highway",
  ramp: "ramp",
};
const generatedRoadProfiles = {
  schemaVersion: 1,
  tilePixels: toJsonValue(
    findProperty(constantsObject, "grid").properties.find(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "texturePixelsPerTile",
    ).initializer,
  ),
  metersPerPixel: toJsonValue(
    findProperty(constantsObject, "grid").properties.find(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "metersPerPixel",
    ).initializer,
  ),
  maxRoadRiseStepsPerTile: toJsonValue(
    findProperty(constantsObject, "terrain").properties.find(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "maxRoadRiseStepsPerTile",
    ).initializer,
  ),
  roadCurveContinuityToleranceMeters: toJsonValue(
    findProperty(constantsObject, "debug").properties.find(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "roadCurveContinuityToleranceMeters",
    ).initializer,
  ),
  roads: toJsonValue(roadsObject),
  profiles: Object.fromEntries(
    Object.entries(profileIds).map(([sourceName, id]) => {
      const property = profileObject.properties.find(
        (candidate) =>
          ts.isPropertyAssignment(candidate) &&
          ts.isIdentifier(candidate.name) &&
          candidate.name.text === sourceName,
      );
      if (!property?.initializer) {
        throw new Error(`Could not find road profile ${sourceName}.`);
      }
      return [id, toJsonValue(property.initializer)];
    }),
  ),
};
const generatedRoadProfilesText = `${JSON.stringify(generatedRoadProfiles, null, 2)}\n`;
const generatedBuildingValidationConstantsText = `${JSON.stringify(buildingValidationConstants, null, 2)}\n`;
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

if (checkOnly) {
  const relativePath = relative(repositoryRoot, roadProfileOutputPath);
  const actualText = existsSync(roadProfileOutputPath)
    ? readFileSync(roadProfileOutputPath, "utf8").replace(/\r\n/g, "\n")
    : "";
  if (actualText !== generatedRoadProfilesText) {
    console.error(`${relativePath} is out of date; run "pnpm codegen".`);
    isOutOfDate = true;
  }
} else {
  mkdirSync(dirname(roadProfileOutputPath), { recursive: true });
  writeFileSync(roadProfileOutputPath, generatedRoadProfilesText, "utf8");
  console.log(`Generated ${relative(repositoryRoot, roadProfileOutputPath)}`);
}

if (checkOnly) {
  const relativePath = relative(repositoryRoot, buildingValidationOutputPath);
  const actualText = existsSync(buildingValidationOutputPath)
    ? readFileSync(buildingValidationOutputPath, "utf8").replace(/\r\n/g, "\n")
    : "";
  if (actualText !== generatedBuildingValidationConstantsText) {
    console.error(`${relativePath} is out of date; run "pnpm codegen".`);
    isOutOfDate = true;
  }
} else {
  mkdirSync(dirname(buildingValidationOutputPath), { recursive: true });
  writeFileSync(
    buildingValidationOutputPath,
    generatedBuildingValidationConstantsText,
    "utf8",
  );
  console.log(
    `Generated ${relative(repositoryRoot, buildingValidationOutputPath)}`,
  );
}

if (checkOnly && isOutOfDate) {
  process.exitCode = 1;
} else if (checkOnly) {
  console.log("Generated Rust constants are up to date.");
}
