import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { testPort } from "./test-ports.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const gameRoot = path.join(root, "apps", "game");
const requireFromGame = createRequire(path.join(gameRoot, "package.json"));
const ts = requireFromGame("typescript");
const registrySource = fs.readFileSync(
  path.join(gameRoot, "src", "test-scenes", "registry.ts"),
  "utf8",
);
const registryJavascript = ts.transpileModule(registrySource, {
  compilerOptions: { module: ts.ModuleKind.ES2022 },
}).outputText;
const { TEST_SCENES } = await import(
  `data:text/javascript;base64,${Buffer.from(registryJavascript).toString("base64")}`
);
const args = process.argv.slice(2);
const sceneList = args.includes("--list");

if (sceneList) {
  for (const scene of TEST_SCENES) {
    console.log(`${scene.id}\t[${scene.area}]\t${scene.description}`);
  }
} else {
  await renderScene(args);
}

async function renderScene(input) {
  const [id] = input.filter((argument) => !argument.startsWith("--"));
  const scene = TEST_SCENES.find((entry) => entry.id === id);
  if (!scene) {
    throw new Error(
      `Unknown scene "${id ?? ""}". Available scenes: ${TEST_SCENES.map((entry) => entry.id).join(", ")}`,
    );
  }
  const options = parseOptions(input.slice(1));
  const camera = options.get("--camera") ?? scene.defaultCamera;
  const rotation = options.get("--rotate") ?? "0";
  if (!["0", "90", "180", "270"].includes(rotation)) {
    throw new Error("--rotate must be 0, 90, 180, or 270.");
  }
  const output = path.resolve(
    root,
    options.get("--png") ??
      path.join("docs", "reports", "review", "scenes", `${scene.id}.png`),
  );
  execFileSync("node", ["tools/testing/wasm-stamp.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
  if (scene.id === "building_preview") {
    execFileSync(
      process.execPath,
      [
        "tools/render-headless/cli.mjs",
        "views",
        "tools/building-description/fixtures/valid.json",
        "--views",
        camera,
        "--png",
        output,
        "--rotate",
        rotation,
      ],
      { cwd: root, stdio: "inherit" },
    );
    return;
  }

  const { chromium } = requireFromGame("@playwright/test");
  const port = testPort();
  const origin = `http://127.0.0.1:${port}`;
  const serverResponse = await fetch(origin).catch(() => undefined);
  let server;
  if (!serverResponse?.ok) {
    const vitePath = requireFromGame.resolve("vite");
    const { createServer } = await import(pathToFileURL(vitePath).href);
    server = await createServer({
      configFile: path.join(gameRoot, "vite.config.ts"),
      root: gameRoot,
      server: { host: "127.0.0.1", port, strictPort: true },
    });
    await server.listen();
  }

  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage({
      viewport: scene.viewport ?? { width: 800, height: 600 },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const query = new URLSearchParams({
      test: scene.id,
      camera,
      rotate: rotation,
    });
    await page.goto(`${origin}/?${query}`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator("#app").waitFor({ state: "visible", timeout: 30000 });
    await page
      .locator('#app[data-test-ready="true"]')
      .waitFor({ timeout: 90000 });
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector("#app")?.getAttribute("data-render-frame"),
        ) > 0,
      undefined,
      { timeout: 10000 },
    );
    await page.locator(".game-canvas").screenshot({ path: output });
    if (errors.length)
      throw new Error(`Scene emitted browser errors:\n${errors.join("\n")}`);
    const relativeOutput = path.relative(root, output);
    const displayedOutput =
      relativeOutput === ".." || relativeOutput.startsWith(`..${path.sep}`)
        ? output
        : relativeOutput.split(path.sep).join("/");
    console.log(`Rendered ${scene.id} → ${displayedOutput}`);
  } finally {
    await browser.close();
    await server?.close();
  }
}

function parseOptions(input) {
  const options = new Map();
  for (let index = 0; index < input.length; index++) {
    const option = input[index];
    if (!["--png", "--camera", "--rotate"].includes(option)) {
      throw new Error(`Unknown option "${option}".`);
    }
    const value = input[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`Expected a value after ${option}.`);
    options.set(option, value);
    index++;
  }
  return options;
}
