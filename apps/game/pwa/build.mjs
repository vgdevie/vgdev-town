import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function filesIn(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      files.push(
        ...(await filesIn(join(directory, entry.name), `${relative}/`)),
      );
    } else {
      files.push(relative);
    }
  }
  return files;
}

export function configurePwa(enabled, immutableMaxAge) {
  const buildId = enabled ? randomUUID() : "development";
  return {
    define: {
      __BUILD_ID__: JSON.stringify(buildId),
      __PWA_ENABLED__: JSON.stringify(enabled),
    },
    plugins: enabled
      ? [
          {
            name: "vgdev-pwa",
            transformIndexHtml() {
              return [
                {
                  tag: "link",
                  attrs: { rel: "manifest", href: "/manifest.webmanifest" },
                  injectTo: "head",
                },
                {
                  tag: "meta",
                  attrs: { name: "theme-color", content: "#263634" },
                  injectTo: "head",
                },
                {
                  tag: "meta",
                  attrs: {
                    name: "apple-mobile-web-app-capable",
                    content: "yes",
                  },
                  injectTo: "head",
                },
              ];
            },
            async writeBundle(options) {
              const output = options.dir;
              if (!output)
                throw new Error("PWA build requires an output directory.");
              const manifest = {
                id: "/",
                name: "VGDev Town",
                short_name: "VGDev Town",
                start_url: "/",
                scope: "/",
                display: "fullscreen",
                display_override: ["fullscreen", "standalone"],
                background_color: "#b5c3c0",
                theme_color: "#263634",
                icons: [192, 512].flatMap((size) =>
                  ["any", "maskable"].map((purpose) => ({
                    src: `/icons/town-${size}.png`,
                    sizes: `${size}x${size}`,
                    type: "image/png",
                    purpose,
                  })),
                ),
              };
              await writeFile(
                join(output, "manifest.webmanifest"),
                JSON.stringify(manifest, null, 2),
              );
              const files = (await filesIn(output))
                .filter(
                  (file) =>
                    file === "index.html" ||
                    file === "manifest.webmanifest" ||
                    /^icons\/town-(192|512)\.png$/.test(file) ||
                    /^assets\/.*\.(js|css|wasm)$/.test(file),
                )
                .sort();
              const config = {
                globalHeaders: { "Cache-Control": "no-cache" },
                // Wildcards keep the file under Azure's 20 KB config limit.
                routes: ["js", "css", "wasm"]
                  .filter((extension) => {
                    const assets = files.filter(
                      (file) =>
                        file.startsWith("assets/") &&
                        file.endsWith(`.${extension}`),
                    );
                    return (
                      assets.length > 0 &&
                      assets.every((file) =>
                        /^assets\/.+-[\w-]{8}\.\w+$/.test(file),
                      )
                    );
                  })
                  .map((extension) => ({
                    route: `/assets/*.${extension}`,
                    headers: {
                      "Cache-Control": `public, max-age=${immutableMaxAge}, immutable`,
                    },
                  })),
                navigationFallback: {
                  rewrite: "/index.html",
                  exclude: [
                    "/assets/*",
                    "/icons/*",
                    "/sw.js",
                    "/manifest.webmanifest",
                    "/chunks/*",
                    "/*.{js,css,wasm,json,png,webmanifest}",
                  ],
                },
                mimeTypes: {
                  ".wasm": "application/wasm",
                  ".webmanifest": "application/manifest+json",
                  ".js": "application/javascript",
                },
              };
              await writeFile(
                join(output, "staticwebapp.config.json"),
                JSON.stringify(config, null, 2),
              );
              if (
                !files.includes("index.html") ||
                !files.some((file) => file.endsWith(".wasm"))
              ) {
                throw new Error("PWA artifact is missing index.html or WASM.");
              }
              const precache = await Promise.all(
                files.map(async (file) => ({
                  file,
                  sha256: createHash("sha256")
                    .update(await readFile(join(output, file)))
                    .digest("hex"),
                })),
              );
              const template = await readFile(
                new URL("./service-worker.js", import.meta.url),
                "utf8",
              );
              const worker = template
                .replace("__BUILD_ID_LITERAL__", JSON.stringify(buildId))
                .replace("__PRECACHE_LITERAL__", JSON.stringify(precache));
              await writeFile(join(output, "sw.js"), worker);
            },
          },
        ]
      : [],
  };
}
