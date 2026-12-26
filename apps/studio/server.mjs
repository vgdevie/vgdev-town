import http from "node:http";
import { spawn, execFile } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { readFile, readdir, rename, stat, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { createServer as createViteServer } from "vite";
import {
  allowedStudioWrite,
  atomicWriteJson,
  readBlenderAgentPackage,
  readBlenderPrompt,
  readJson,
  sha256,
} from "./server-lib.mjs";
import { resolveGameplay, orderGameplayKeys } from "../../tools/catalog/gameplay.mjs";
import buildingSchema from "../../packages/shared/schemas/gameplay/building.schema.json" with { type: "json" };
import categoriesSchema from "../../packages/shared/schemas/gameplay/categories.schema.json" with { type: "json" };
import tagsSchema from "../../packages/shared/schemas/gameplay/tags.schema.json" with { type: "json" };
import aliasesSchema from "../../packages/shared/schemas/gameplay/id-aliases.schema.json" with { type: "json" };

const studioDir = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const values = { root: resolve(studioDir, "../.."), port: 4179 };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--root") values.root = resolve(argv[++index]);
    else if (argv[index] === "--port") values.port = Number(argv[++index]);
  }
  return values;
}

async function readText(path) {
  return readFile(path, "utf8");
}

async function atomicWriteDirect(target, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, text, "utf8");
  await rename(temp, target);
  return text;
}

async function sendJson(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

const ajv = new Ajv2020({ allErrors: true, ownProperties: true, strict: false });
const validateBuilding = ajv.compile(buildingSchema);
const validateCategories = ajv.compile(categoriesSchema);
const validateTags = ajv.compile(tagsSchema);
const validateAliases = ajv.compile(aliasesSchema);

function validateGameplay(value, categories, tags) {
  if (!validateBuilding(value)) return validateBuilding.errors ?? [];
  if (!Object.hasOwn(categories.categories ?? {}, value.category)) {
    return [{ instancePath: "/category", message: "unknown category" }];
  }
  for (const tag of value.tags ?? []) {
    if (!Object.hasOwn(tags.tags ?? {}, tag)) {
      return [{ instancePath: "/tags", message: `unknown tag: ${tag}` }];
    }
  }
  return [];
}

async function gitStatus(root, slug) {
  const path = `assets/buildings/${slug}`;
  return new Promise((resolvePromise) => {
    execFile("git", ["status", "--short", "--", path], { cwd: root }, (error, stdout) => {
      resolvePromise(error ? "unknown" : stdout.trim() ? "changed" : "clean");
    });
  });
}

async function gitDiff(root, target) {
  return new Promise((resolvePromise) => {
    execFile("git", ["diff", "--", target], { cwd: root, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolvePromise(error ? "" : stdout);
    });
  });
}

export async function collectStudioState(root) {
  const rootAbsolute = resolve(root);
  const categories = await readJson(join(rootAbsolute, "assets/registry/categories.json"));
  const tags = await readJson(join(rootAbsolute, "assets/registry/tags.json"));
  const aliases = await readJson(join(rootAbsolute, "assets/registry/id-aliases.json"));
  const catalog = await readJson(join(rootAbsolute, "assets/buildings/catalog.json"));
  const buildings = [];
  const buildingsRoot = join(rootAbsolute, "assets/buildings");
  for (const entry of await readdir(buildingsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = join(buildingsRoot, entry.name);
    const gameplayPath = join(directory, "gameplay.json");
    if (!existsSync(gameplayPath)) continue;
    const gameplayText = await readText(gameplayPath);
    const gameplay = JSON.parse(gameplayText);
    const description = existsSync(join(directory, "description.json"))
      ? await readJson(join(directory, "description.json"))
      : null;
    const asset = existsSync(join(directory, "asset.json"))
      ? await readJson(join(directory, "asset.json"))
      : null;
    const preview = `/api/preview/${encodeURIComponent(entry.name)}`;
    const lotPropsPath = join(directory, "build/lot_props.json");
    const lotProps = existsSync(lotPropsPath)
      ? await readJson(lotPropsPath)
      : { schema: "lot-props/1", props: asset?.lot_props ?? [] };
    buildings.push({
      slug: entry.name,
      gameplay,
      resolved: resolveGameplay(gameplay, categories),
      sha256: sha256(gameplayText),
      description,
      asset,
      preview,
      lotProps,
      gitStatus: await gitStatus(rootAbsolute, entry.name),
      diff: await gitDiff(rootAbsolute, `assets/buildings/${entry.name}/gameplay.json`),
    });
  }
  buildings.sort((left, right) => left.slug.localeCompare(right.slug));
  return {
    schema: "vgdev-studio/1",
    root: rootAbsolute,
    catalog,
    categories,
    tags,
    aliases,
    buildings,
  };
}

export async function createStudioServer(options = {}) {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(options.root ?? args.root);
  const port = options.port ?? args.port;
  const vite = await createViteServer({
    root: studioDir,
    logLevel: "error",
    server: { middlewareMode: true },
  });
  const clients = new Set();

  async function broadcast(event, detail) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(detail)}\n\n`;
    for (const client of clients) client.write(payload);
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${request.headers.host ?? "127.0.0.1"}`);
      if (url.pathname === "/api/state" && request.method === "GET") {
        return sendJson(response, 200, await collectStudioState(root));
      }
      if (url.pathname === "/api/blender-prompt" && request.method === "GET") {
        return sendJson(response, 200, { text: await readBlenderPrompt(root) });
      }
      if (url.pathname === "/api/blender-agent-package" && request.method === "GET") {
        const zip = await readBlenderAgentPackage(root);
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="blender-agent-package.zip"',
          "cache-control": "no-store",
        });
        return response.end(zip);
      }
      if (url.pathname === "/api/catalog" && request.method === "GET") {
        return sendJson(response, 200, await readJson(join(root, "assets/buildings/catalog.json")));
      }
      if (url.pathname === "/api/buildings" && request.method === "GET") {
        const state = await collectStudioState(root);
        return sendJson(response, 200, state.buildings);
      }
      if (url.pathname.startsWith("/api/building/") && request.method === "GET") {
        const slug = decodeURIComponent(url.pathname.slice("/api/building/".length));
        const state = await collectStudioState(root);
        const building = state.buildings.find((item) => item.slug === slug);
        return building
          ? sendJson(response, 200, building)
          : sendJson(response, 404, { ok: false, code: "ASSET_NOT_FOUND" });
      }
      if (url.pathname === "/api/registries" && request.method === "GET") {
        const state = await collectStudioState(root);
        return sendJson(response, 200, {
          categories: state.categories,
          tags: state.tags,
          aliases: state.aliases,
        });
      }
      if (url.pathname === "/api/events" && request.method === "GET") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(": connected\n\n");
        clients.add(response);
        request.on("close", () => clients.delete(response));
        return;
      }
      if (url.pathname.startsWith("/api/preview/") && request.method === "GET") {
        const slug = decodeURIComponent(url.pathname.slice("/api/preview/".length));
        const candidates = [
          join(root, "apps/game/public/buildings", slug, "thumb.png"),
          join(root, "assets/buildings", slug, "build/preview.png"),
          join(root, "assets/buildings", slug, "build/preview.jpg"),
        ];
        const candidate = candidates.find((path) => existsSync(path));
        if (!candidate) return sendJson(response, 404, { ok: false, error: "Preview not found" });
        const bytes = await readFile(candidate);
        response.writeHead(200, {
          "content-type": candidate.toLowerCase().endsWith(".jpg") ? "image/jpeg" : "image/png",
          "cache-control": "no-store",
        });
        return response.end(bytes);
      }
      if (/^\/api\/model\/[^/]+\/[^/]+$/.test(url.pathname) && request.method === "GET") {
        const parts = url.pathname.split("/");
        const slug = decodeURIComponent(parts[3]);
        const filename = decodeURIComponent(parts[4]);
        const contentTypes = {
          ".glb": "model/gltf-binary",
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".json": "application/json",
        };
        const extension = filename.slice(filename.lastIndexOf(".")).toLowerCase();
        if (!/^[\w-]+$/.test(slug) || !/^[\w.-]+$/.test(filename) || filename.includes("..") || !contentTypes[extension]) {
          return sendJson(response, 400, { ok: false, code: "ASSET_PATH_INVALID" });
        }
        // The game ships these files; fall back to the raw build output for unpublished buildings.
        const assetPath = [
          join(root, "apps/game/public/buildings", slug, filename),
          join(root, "assets/buildings", slug, "build", filename),
        ].find((path) => existsSync(path));
        if (!assetPath) return sendJson(response, 404, { ok: false, code: "ASSET_BUILD_MISSING" });
        const bytes = await readFile(assetPath);
        response.writeHead(200, { "content-type": contentTypes[extension], "cache-control": "no-store" });
        return response.end(bytes);
      }
      if (url.pathname.startsWith("/api/lotprops/") && request.method === "GET") {
        const slug = decodeURIComponent(url.pathname.slice("/api/lotprops/".length));
        const state = await collectStudioState(root);
        const building = state.buildings.find((item) => item.slug === slug);
        return building
          ? sendJson(response, 200, building.lotProps)
          : sendJson(response, 404, { ok: false, code: "ASSET_NOT_FOUND" });
      }
      if (url.pathname.startsWith("/api/gameplay/") && request.method === "PUT") {
        const slug = decodeURIComponent(url.pathname.slice("/api/gameplay/".length));
        const body = await readBody(request);
        const target = join(root, "assets/buildings", slug, "gameplay.json");
        if (!allowedStudioWrite(root, target)) {
          return sendJson(response, 403, { ok: false, code: "STUDIO_WRITE_FORBIDDEN" });
        }
        if (!existsSync(target)) return sendJson(response, 404, { ok: false, code: "GAMEPLAY_MISSING" });
        const currentText = await readText(target);
        const baseSha = body.baseSha256 ?? body.baseHash;
        if (baseSha && baseSha !== sha256(currentText)) {
          return sendJson(response, 409, {
            ok: false,
            code: "STUDIO_CONFLICT",
            sha256: sha256(currentText),
            current: JSON.parse(currentText),
          });
        }
        const categories = await readJson(join(root, "assets/registry/categories.json"));
        const tags = await readJson(join(root, "assets/registry/tags.json"));
        const value = body.value ?? body;
        const issues = validateGameplay(value, categories, tags);
        if (issues.length) {
          return sendJson(response, 422, { ok: false, code: "SCHEMA_VALIDATION_FAILED", issues });
        }
        if (value.id !== `core:building/${slug}`) {
          return sendJson(response, 422, { ok: false, code: "GAMEPLAY_ID_MISMATCH", issues: [] });
        }
        const result = await atomicWriteJson(target, orderGameplayKeys(value), { root });
        await broadcast("change", { path: `assets/buildings/${slug}/gameplay.json`, sha256: result.sha256 });
        return sendJson(response, 200, { ok: true, ...result });
      }
      if (url.pathname.startsWith("/api/registry/") && request.method === "GET") {
        const name = decodeURIComponent(url.pathname.slice("/api/registry/".length));
        if (!["categories", "tags", "id-aliases"].includes(name)) {
          return sendJson(response, 404, { ok: false, code: "NOT_FOUND" });
        }
        return sendJson(response, 200, await readJson(join(root, "assets/registry", `${name}.json`)));
      }
      if (url.pathname.startsWith("/api/registry/") && request.method === "PUT") {
        const name = decodeURIComponent(url.pathname.slice("/api/registry/".length));
        if (!["categories", "tags", "id-aliases"].includes(name)) {
          return sendJson(response, 403, { ok: false, code: "STUDIO_WRITE_FORBIDDEN" });
        }
        const target = join(root, "assets/registry", `${name}.json`);
        if (!allowedStudioWrite(root, target)) {
          return sendJson(response, 403, { ok: false, code: "STUDIO_WRITE_FORBIDDEN" });
        }
        const body = await readBody(request);
        const value = body.value ?? body;
        const currentText = existsSync(target) ? await readText(target) : "";
        const baseSha = body.baseSha256 ?? body.baseHash;
        if (baseSha && baseSha !== sha256(currentText)) {
          return sendJson(response, 409, {
            ok: false,
            code: "STUDIO_CONFLICT",
            sha256: sha256(currentText),
            current: currentText ? JSON.parse(currentText) : null,
          });
        }
        const validators = { categories: validateCategories, tags: validateTags, "id-aliases": validateAliases };
        const issues = [];
        if (!validators[name](value)) issues.push(...(validators[name].errors ?? []));
        if (issues.length) return sendJson(response, 422, { ok: false, code: "SCHEMA_VALIDATION_FAILED", issues });
        const result = await atomicWriteJson(target, value, { root });
        await broadcast("change", { path: `assets/registry/${name}.json`, sha256: result.sha256 });
        return sendJson(response, 200, { ok: true, ...result });
      }
      if (url.pathname === "/api/rename" && request.method === "POST") {
        const body = await readBody(request);
        const slug = body.slug;
        const newId = body.newId;
        if (!/^core:building\/[a-z0-9_]+$/.test(newId)) {
          return sendJson(response, 422, { ok: false, code: "INVALID_ID" });
        }
        const oldFolder = join(root, "assets/buildings", slug);
        const newFolderName = newId.split("/").pop();
        const newFolder = join(root, "assets/buildings", newFolderName);
        if (!existsSync(oldFolder)) return sendJson(response, 404, { ok: false, code: "ASSET_NOT_FOUND" });
        if (existsSync(newFolder)) return sendJson(response, 409, { ok: false, code: "ASSET_EXISTS" });
        await rename(oldFolder, newFolder);
        for (const name of ["gameplay.json", "description.json", "asset.json"]) {
          const path = join(newFolder, name);
          if (!existsSync(path)) continue;
          const value = await readJson(path);
          value.id = newId;
          await atomicWriteDirect(path, value);
        }
        const aliasPath = join(root, "assets/registry/id-aliases.json");
        const aliases = await readJson(aliasPath);
        const oldId = `core:building/${slug}`;
        aliases.aliases[oldId] = newId;
        await atomicWriteJson(aliasPath, aliases, { root });
        await broadcast("rename", { slug, newSlug: newFolderName, oldId, newId });
        return sendJson(response, 200, { ok: true, slug: newFolderName, id: newId });
      }
      if (url.pathname === "/api/build" && request.method === "POST") {
        const result = await new Promise((resolvePromise) => {
          execFile("pnpm", ["building:game-assets"], { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
            resolvePromise({ ok: !error, code: error?.code ?? 0, stdout, stderr });
          });
        });
        await broadcast("build", result);
        return sendJson(response, result.ok ? 200 : 500, result);
      }
      if (request.method === "GET" || request.method === "HEAD") {
        return vite.middlewares(request, response);
      }
      return sendJson(response, 404, { ok: false, code: "NOT_FOUND" });
    } catch (error) {
      if (error instanceof SyntaxError) return sendJson(response, 400, { ok: false, code: "JSON_PARSE_ERROR", message: error.message });
      return sendJson(response, 500, { ok: false, code: "INTERNAL_ERROR", message: error.message });
    }
  });

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolvePromise);
  });
  const assetsRoot = join(root, "assets");
  if (existsSync(assetsRoot)) {
    watch(assetsRoot, { recursive: true }, (_event, filename) => {
      if (filename) broadcast("change", { path: filename.toString().replaceAll(sep, "/") });
    });
  }

  if (!existsSync(join(root, "node_modules"))) {
    // The studio does not require installing dependencies itself.
  }

  const address = `http://127.0.0.1:${port}`;
  return { server, vite, address, root, port };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const studio = await createStudioServer();
  console.log(`Asset Studio: ${studio.address}`);
  const open =
    process.platform === "win32"
      ? () => spawn("cmd.exe", ["/c", "start", "", studio.address], { detached: true, stdio: "ignore" })
      : process.platform === "darwin"
        ? () => spawn("open", [studio.address], { detached: true, stdio: "ignore" })
        : () => spawn("xdg-open", [studio.address], { detached: true, stdio: "ignore" });
  open();
}
