import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { testPort } from "../../../tools/testing/test-ports.mjs";

const base = fileURLToPath(new URL("..", import.meta.url));
const port = testPort(2);
let release = "A";
let wasmFault = "";
const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  if (request.method === "POST" && url.pathname === "/__test/release") {
    const next = url.searchParams.get("build");
    if (next !== "A" && next !== "B" && next !== "C" && next !== "native") {
      response.writeHead(400).end("Invalid build");
      return;
    }
    release = next;
    wasmFault = url.searchParams.get("wasmFault") ?? "";
    response.writeHead(204).end();
    return;
  }
  const directories = {
    A: ".pwa-test-a",
    B: "dist",
    C: ".pwa-test-c",
    native: ".pwa-test-native",
  };
  const root = resolve(base, directories[release]);
  const path = resolve(
    root,
    `.${url.pathname === "/" ? "/index.html" : url.pathname}`,
  );
  if (
    !path.startsWith(root + sep) ||
    (wasmFault === "missing" && path.endsWith(".wasm"))
  ) {
    response.writeHead(404).end("Not found");
    return;
  }
  try {
    const body =
      wasmFault === "corrupt" && path.endsWith(".wasm")
        ? Buffer.from("corrupted WASM")
        : await readFile(path);
    response
      .writeHead(200, {
        "Content-Type": mime[extname(path)] ?? "application/octet-stream",
        "Cache-Control": "no-cache",
      })
      .end(body);
  } catch (error) {
    if (error.code === "ENOENT") response.writeHead(404).end("Not found");
    else {
      console.error(error);
      response.writeHead(500).end("Server error");
    }
  }
}).listen(port, "127.0.0.1");
