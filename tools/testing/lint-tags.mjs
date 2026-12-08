import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const requireFromGame = createRequire(
  path.join(root, "apps", "game", "package.json"),
);
const ts = requireFromGame("typescript");
const areaNames = Object.keys(
  JSON.parse(
    fs.readFileSync(path.join(root, "tools", "testing", "areas.json"), "utf8"),
  ),
);
const fix = process.argv.includes("--fix");

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(file);
    return file.endsWith(".spec.ts") ? [file] : [];
  });
}

function defaultArea(file) {
  const name = path.basename(file);
  if (name.includes("water")) return "water";
  if (name.includes("wall")) return "walls";
  if (name.includes("road") || name.includes("intersection")) return "roads";
  if (name.includes("terrain")) return "terrain";
  if (name.includes("chunk") || name === "grid-basic.spec.ts") return "chunks";
  if (name.includes("pwa") || file.includes(`${path.sep}pwa-tests${path.sep}`))
    return "pwa";
  if (name.includes("traffic")) return "traffic";
  if (name.includes("building")) return "buildings";
  if (name.includes("worldgen") || name.includes("generation"))
    return "worldgen";
  return "ui";
}

function isTestCall(node) {
  if (!ts.isCallExpression(node)) return false;
  let expression = node.expression;
  if (ts.isPropertyAccessExpression(expression)) {
    if (!["skip", "only", "fixme", "fail"].includes(expression.name.text))
      return false;
    expression = expression.expression;
  }
  return ts.isIdentifier(expression) && expression.text === "test";
}

const errors = [];
for (const file of [
  ...walk(path.join(root, "apps", "game", "visual-tests")),
  ...walk(path.join(root, "apps", "game", "pwa-tests")),
]) {
  const source = fs.readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const area = defaultArea(file);
  const edits = [];
  function visit(node) {
    if (isTestCall(node)) {
      const title = node.arguments[0];
      if (
        !title ||
        !(
          ts.isStringLiteralLike(title) ||
          ts.isTemplateExpression(title) ||
          ts.isNoSubstitutionTemplateLiteral(title)
        )
      ) {
        errors.push(
          `${path.relative(root, file)}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: test title must be a string`,
        );
      } else {
        const titleText = title.getText(sourceFile);
        if (!areaNames.some((name) => titleText.includes(`@${name}`))) {
          if (fix) {
            edits.push({ position: title.end - 1, text: ` @${area}` });
          } else {
            errors.push(
              `${path.relative(root, file)}:${sourceFile.getLineAndCharacterOfPosition(title.getStart()).line + 1}: missing @<area> tag`,
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (fix && edits.length) {
    let updated = source;
    for (const edit of edits.sort((a, b) => b.position - a.position)) {
      updated = `${updated.slice(0, edit.position)}${edit.text}${updated.slice(edit.position)}`;
    }
    fs.writeFileSync(file, updated);
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    fix
      ? "Tagged all untagged Playwright tests."
      : "All Playwright tests have an area tag.",
  );
}
