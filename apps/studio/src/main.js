import "./styles.css";

let state = null;
let screen = "catalog";
let selectedSlug = null;
let selectedTable = new Set();
let jsonMode = false;
let localJson = "";
let unsavedSha = null;

const app = document.getElementById("app");

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(value.message || value.code || "Studio request failed");
    error.status = response.status;
    error.body = value;
    throw error;
  }
  return value;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function buildingName(building) {
  return building.gameplay?.name?.en ?? building.slug;
}

function renderShell() {
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand">Asset Studio</div>
        <nav class="nav">
          ${["catalog", "table", "card", "registries", "compare"]
            .map((item) => `<button data-screen="${item}" class="${screen === item ? "active" : ""}">${item === "catalog" ? "Catalog" : item === "table" ? "Table" : item === "card" ? "Card" : item === "registries" ? "Registries" : "Compare"}</button>`)
            .join("")}
        </nav>
        <button id="build-catalog" class="build-button">Build catalog</button>
      </aside>
      <main class="main">
        <header class="topbar">
          <h1 id="screen-title"></h1>
          <span class="status" id="studio-status">Ready</span>
        </header>
        <section class="content" id="content"></section>
      </main>
    </div>
    <dialog id="conflict" class="dialog">
      <form method="dialog">
        <strong>File changed on disk</strong>
        <p id="conflict-text">This gameplay.json changed outside the studio.</p>
        <div class="dialog-actions">
          <button class="secondary" value="disk">Take from disk</button>
          <button class="secondary" value="diff">Show diff</button>
          <button class="primary" value="mine">Keep mine</button>
        </div>
      </form>
    </dialog>
  `;
  document.querySelectorAll("[data-screen]").forEach((button) => {
    button.addEventListener("click", () => {
      screen = button.dataset.screen;
      render();
    });
  });
  document.getElementById("build-catalog").addEventListener("click", buildCatalog);
}

function render() {
  if (!state) return;
  document.querySelectorAll("[data-screen]").forEach((button) =>
    button.classList.toggle("active", button.dataset.screen === screen),
  );
  const titles = { catalog: "Catalog", table: "Property table", card: "Building card", registries: "Registries", compare: "Compare" };
  document.getElementById("screen-title").textContent = titles[screen];
  const content = document.getElementById("content");
  if (screen === "catalog") renderCatalog(content);
  if (screen === "table") renderTable(content);
  if (screen === "card") renderCard(content);
  if (screen === "registries") renderRegistries(content);
  if (screen === "compare") renderCompare(content);
}

function renderCatalog(root) {
  root.innerHTML = `
    <div class="toolbar">
      <input id="search" placeholder="Search buildings" />
      <select id="category-filter"><option value="">All categories</option>${Object.keys(state.categories.categories).map((key) => `<option>${key}</option>`).join("")}</select>
      <select id="status-filter"><option value="">All statuses</option><option>draft</option><option>approved</option><option>hidden</option></select>
    </div>
    <div class="grid" id="catalog-grid"></div>
  `;
  const draw = () => {
    const query = document.getElementById("search").value.trim().toLowerCase();
    const category = document.getElementById("category-filter").value;
    const status = document.getElementById("status-filter").value;
    const buildings = state.buildings.filter((building) => {
      const matchQuery = !query || buildingName(building).toLowerCase().includes(query) || building.slug.includes(query);
      const matchCategory = !category || building.gameplay.category === category;
      const matchStatus = !status || building.gameplay.status === status;
      return matchQuery && matchCategory && matchStatus;
    });
    document.getElementById("catalog-grid").innerHTML = buildings.map((building) => `
      <article class="card" data-slug="${escapeHtml(building.slug)}">
        ${building.preview ? `<img src="${building.preview}" alt="" />` : `<div style="height:150px;background:#0d1116"></div>`}
        <div class="card-body">
          <div class="card-title">${escapeHtml(buildingName(building))}</div>
          <div class="card-meta">${escapeHtml(building.gameplay.category)} · ${escapeHtml(building.gameplay.status)}</div>
          <div class="card-meta ${building.gitStatus === "changed" ? "changed" : ""}">${escapeHtml(building.slug)} · ${escapeHtml(building.gitStatus)}</div>
        </div>
      </article>
    `).join("");
    document.querySelectorAll(".card[data-slug]").forEach((card) => card.addEventListener("click", () => {
      selectedSlug = card.dataset.slug;
      screen = "card";
      render();
    }));
  };
  root.querySelectorAll("input,select").forEach((element) => element.addEventListener("input", draw));
  draw();
}

function renderTable(root) {
  root.innerHTML = `
    <div class="toolbar">
      <select id="bulk-status"><option value="">Status</option><option>draft</option><option>approved</option><option>hidden</option></select>
      <button id="bulk-apply" class="primary">Apply to selected</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th><input type="checkbox" id="select-all" /></th><th>ID</th><th>Name</th><th>Category</th><th>Status</th><th>Residents</th><th>Jobs</th><th>Visitors</th><th>Freight</th></tr></thead>
      <tbody>${state.buildings.map((building) => {
        const trip = building.resolved.trip_profile ?? {};
        return `<tr data-slug="${escapeHtml(building.slug)}" class="${selectedTable.has(building.slug) ? "selected" : ""}">
          <td><input type="checkbox" class="row-check" data-slug="${escapeHtml(building.slug)}" ${selectedTable.has(building.slug) ? "checked" : ""}/></td>
          <td><button class="link" data-open="${escapeHtml(building.slug)}">${escapeHtml(building.slug)}</button></td>
          <td>${escapeHtml(buildingName(building))}</td>
          <td>${escapeHtml(building.gameplay.category)}</td>
          <td>${escapeHtml(building.gameplay.status)}</td>
          <td>${escapeHtml(trip.residents ?? "")}</td><td>${escapeHtml(trip.jobs ?? "")}</td><td>${escapeHtml(trip.visitors ?? "")}</td><td>${escapeHtml(trip.freight ?? "")}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>
  `;
  root.querySelectorAll(".row-check").forEach((checkbox) => checkbox.addEventListener("change", () => {
    if (checkbox.checked) selectedTable.add(checkbox.dataset.slug);
    else selectedTable.delete(checkbox.dataset.slug);
    renderTable(root);
  }));
  root.querySelector("#select-all").addEventListener("change", (event) => {
    selectedTable = new Set(event.target.checked ? state.buildings.map((building) => building.slug) : []);
    renderTable(root);
  });
  root.querySelectorAll("[data-open]").forEach((button) => button.addEventListener("click", () => {
    selectedSlug = button.dataset.open;
    screen = "card";
    render();
  }));
  root.querySelector("#bulk-apply").addEventListener("click", async () => {
    const status = root.querySelector("#bulk-status").value;
    if (!status) return;
    for (const slug of selectedTable) await saveBuilding(slug, { status });
    await reloadState();
  });
}

async function saveBuilding(slug, patch) {
  const building = state.buildings.find((item) => item.slug === slug);
  if (!building) return;
  const value = JSON.parse(JSON.stringify(building.gameplay));
  Object.assign(value, patch);
  try {
    await api(`/api/gameplay/${encodeURIComponent(slug)}`, {
      method: "PUT",
      body: JSON.stringify({ value, baseSha256: building.sha256 }),
    });
  } catch (error) {
    if (error.status === 409) await showConflict(error.body, slug, value);
  }
}

function showConflict(conflict, slug, mine) {
  return new Promise((resolvePromise) => {
    const dialog = document.getElementById("conflict");
    document.getElementById("conflict-text").textContent = `assets/buildings/${slug}/gameplay.json changed on disk.`;
    dialog.returnValue = "";
    dialog.showModal();
    dialog.onclose = async () => {
      if (dialog.returnValue === "disk") {
        await reloadState();
      } else if (dialog.returnValue === "mine") {
        await api(`/api/gameplay/${encodeURIComponent(slug)}`, {
          method: "PUT",
          body: JSON.stringify({ value: mine, baseSha256: conflict.sha256 }),
        }).catch(() => {});
        await reloadState();
      } else if (dialog.returnValue === "diff") {
        document.getElementById("studio-status").textContent = "Disk version differs; JSON tab shows current data";
      }
      resolvePromise();
    };
  });
}

function renderCard(root) {
  const building = state.buildings.find((item) => item.slug === selectedSlug) ?? state.buildings[0];
  if (!building) {
    root.innerHTML = "<p>No buildings in catalog.</p>";
    return;
  }
  selectedSlug = building.slug;
  const gameplay = building.gameplay;
  root.innerHTML = `
    <div class="card-layout card-detail-layout">
      <aside class="preview">
        <div class="scene-shell">
          <canvas id="studio-canvas" data-slug="${escapeHtml(building.slug)}"></canvas>
          <div class="lod-controls" aria-label="LOD level">
            <button data-lod="0" class="secondary">LOD0</button>
            <button data-lod="1" class="secondary">LOD1</button>
            <button data-lod="2" class="secondary">LOD2</button>
          </div>
          <div id="lod-info" class="card-meta" data-triangles="0">Preparing model...</div>
          <div id="prop-info" class="card-meta" data-props="0">Props: 0</div>
        </div>
        <div class="card-title">${escapeHtml(buildingName(building))}</div>
        <div class="card-meta">${escapeHtml(building.slug)}</div>
        <button class="secondary" id="reload-card" style="margin-top:12px">Reload from disk</button>
      </aside>
      <section class="form-panel">
        <div class="tabs"><button data-tab="form" class="active">Form</button><button data-tab="json">JSON</button><button data-tab="git">Diff</button></div>
        <div class="tab-content" id="card-tab"></div>
      </section>
      <aside class="json-panel" id="json-panel" style="display:none"></aside>
    </div>
  `;
  localJson = JSON.stringify(gameplay, null, 2);
  unsavedSha = building.sha256;
  const tab = root.querySelector("#card-tab");
  renderForm(tab, building);
  root.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => {
    root.querySelectorAll("[data-tab]").forEach((item) => item.classList.toggle("active", item === button));
    if (button.dataset.tab === "form") renderForm(tab, building);
    if (button.dataset.tab === "json") renderJsonTab(tab, building);
    if (button.dataset.tab === "git") tab.innerHTML = `<pre style="white-space:pre-wrap">${escapeHtml(building.diff || "No changes")}</pre>`;
  }));
  root.querySelector("#reload-card").addEventListener("click", reloadState);
  root.querySelectorAll("[data-lod]").forEach((button) => {
    button.addEventListener("click", () => {
      const level = Number(button.dataset.lod);
      const lodInfo = document.getElementById("lod-info");
      if (lodInfo) lodInfo.textContent = lodInfo.dataset.triangles
        ? `LOD${level} · ${lodInfo.dataset.triangles} triangles`
        : `LOD${level} · 0 triangles`;
    });
  });
  mountStudioScene(building, "studio-canvas").catch((error) => {
    document.getElementById("lod-info").textContent = `3D unavailable: ${error.message}`;
  });
}

function renderForm(root, building) {
  const value = jsonMode ? safeJson(localJson) ?? building.gameplay : building.gameplay;
  root.innerHTML = "";
  const categories = Object.keys(state.categories.categories);
  root.append(field("name", "name", value, value.name, "localized", { keys: ["en", "uk"] }));
  root.append(field("status", "status", value, value.status, "enum", { options: ["draft", "approved", "hidden"] }));
  root.append(field("category", "category", value, value.category, "category", { options: categories }));
  root.append(field("tags", "tags", value, value.tags, "tags", { options: Object.keys(state.tags.tags) }));
  root.append(field("capacity.students", "students", value.capacity ?? {}, value.capacity?.students, "number"));
  root.append(field("capacity.jobs", "jobs", value.capacity ?? {}, value.capacity?.jobs, "number"));
  root.append(field("trip_profile.residents", "residents", value.trip_profile ?? {}, value.trip_profile?.residents, "number"));
  root.append(field("trip_profile.jobs", "jobs", value.trip_profile ?? {}, value.trip_profile?.jobs, "number"));
  root.append(field("trip_profile.visitors", "visitors", value.trip_profile ?? {}, value.trip_profile?.visitors, "number"));
  root.append(field("trip_profile.freight", "freight", value.trip_profile ?? {}, value.trip_profile?.freight, "number"));
  for (const [index, influence] of (value.influence ?? building.resolved?.influence ?? []).entries()) {
    if (Object.hasOwn(influence, "radius_tiles")) {
      root.append(field(
        `influence.${index}.radius_tiles`,
        `${influence.kind ?? "influence"} radius_tiles`,
        influence,
        influence.radius_tiles,
        "number",
        { min: 0, "x-ui": "radius-on-map" },
      ));
    }
  }
  const actions = document.createElement("div");
  actions.className = "toolbar";
  actions.innerHTML = `<button class="primary" id="save-building">Save</button><button class="secondary" id="rename-building">Rename id</button>`;
  root.append(actions);
  root.querySelector("#save-building").addEventListener("click", () => saveCurrent(building));
  root.querySelector("#rename-building").addEventListener("click", () => renameBuilding(building));
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function field(path, label, object, value, widget, options = {}) {
  const wrapper = document.createElement("div");
  wrapper.className = "field";
  const inherited = buildingInheritedValue(object, path);
  wrapper.innerHTML = `<label>${escapeHtml(label)}</label>`;
  let control;
  if (widget === "localized") {
    control = document.createElement("div");
    control.innerHTML = (options.keys ?? ["en"]).map((key) =>
      `<input data-path="${path}.${key}" data-widget="localized" placeholder="${key}" value="${escapeHtml(value?.[key] ?? "")}" />`,
    ).join("");
  } else if (widget === "enum" || widget === "category") {
    control = document.createElement("select");
    control.dataset.path = path;
    control.innerHTML = (options.options ?? []).map((option) => `<option ${option === value ? "selected" : ""}>${escapeHtml(option)}</option>`).join("");
  } else if (widget === "tags") {
    control = document.createElement("select");
    control.multiple = true;
    control.dataset.path = path;
    control.dataset.widget = "tags";
    control.innerHTML = (options.options ?? []).map((option) => `<option ${value?.includes(option) ? "selected" : ""}>${escapeHtml(option)}</option>`).join("");
  } else {
    control = document.createElement("input");
    control.type = options["x-ui"] === "radius-on-map" ? "range" : "number";
    if (control.type === "range") {
      control.min = "1";
      control.max = "60";
      control.step = "1";
    }
    control.dataset.path = path;
    control.value = value ?? "";
  }
  wrapper.append(control);
  if (path.startsWith("capacity.") || path.startsWith("trip_profile.") || path === "influence") {
    const override = document.createElement("label");
    override.className = "override";
    override.innerHTML = `<input type="checkbox" class="override" /> Override`;
    wrapper.append(override);
  }
  if (inherited !== undefined) {
    const inheritedLabel = document.createElement("div");
    inheritedLabel.className = "field-error inherited";
    inheritedLabel.textContent = `Inherited: ${typeof inherited === "object" ? JSON.stringify(inherited) : inherited}`;
    wrapper.append(inheritedLabel);
  }
  control.addEventListener("change", syncControlToJson);
  control.querySelectorAll?.("input").forEach((input) => input.addEventListener("input", syncControlToJson));
  return wrapper;
}

function buildingInheritedValue(object, path) {
  return undefined;
}

function setByPath(target, path, value) {
  const parts = path.split(".");
  if (parts[0] === "influence" && !Array.isArray(target.influence)) {
    target.influence = [];
  }
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    cursor[parts[index]] ??= {};
    cursor = cursor[parts[index]];
  }
  cursor[parts.at(-1)] = value;
}

function syncControlToJson(event) {
  const control = event.currentTarget;
  let value = JSON.parse(localJson);
  if (control.dataset.widget === "tags") value.tags = [...control.selectedOptions].map((option) => option.value);
  else if (control.dataset.path) {
    const path = control.dataset.path;
    let next = control.type === "number" || control.type === "range"
      ? (control.value === "" ? null : Number(control.value))
      : control.value;
    if (control.dataset.widget === "localized") next = control.value;
    if (path.includes(".")) setByPath(value, path, next);
    else value[path] = next;
  }
  if (control.tagName === "DIV") {
    control.querySelectorAll("input").forEach((input) => setByPath(value, input.dataset.path, input.value));
  }
  localJson = JSON.stringify(value, null, 2);
  jsonMode = true;
}

async function saveCurrent(building) {
  const value = safeJson(localJson);
  if (!value) {
    document.getElementById("studio-status").textContent = "JSON is invalid";
    return;
  }
  try {
    await api(`/api/gameplay/${encodeURIComponent(building.slug)}`, {
      method: "PUT",
      body: JSON.stringify({ value, baseSha256: unsavedSha }),
    });
    document.getElementById("studio-status").textContent = "Saved";
    await reloadState();
  } catch (error) {
    if (error.status === 409) await showConflict(error.body, building.slug, value);
    else document.getElementById("studio-status").textContent = error.body?.issues?.[0]?.message ?? error.message;
  }
}

function renderJsonTab(root, building) {
  root.innerHTML = `<textarea id="json-editor" spellcheck="false"></textarea><div class="toolbar"><button class="primary" id="save-json">Save JSON</button></div>`;
  const editor = root.querySelector("#json-editor");
  editor.value = localJson;
  editor.addEventListener("input", () => { localJson = editor.value; jsonMode = true; });
  root.querySelector("#save-json").addEventListener("click", () => saveCurrent(building));
}

async function renameBuilding(building) {
  const newId = prompt("New building id", building.gameplay.id);
  if (!newId) return;
  try {
    await api("/api/rename", { method: "POST", body: JSON.stringify({ slug: building.slug, newId }) });
    await reloadState();
  } catch (error) {
    document.getElementById("studio-status").textContent = error.body?.code ?? error.message;
  }
}

function renderRegistries(root) {
  root.innerHTML = `
    <div class="registry">
      <section class="panel"><h3>Categories</h3><div id="categories"></div></section>
      <section class="panel"><h3>Tags</h3><div id="tags"></div></section>
    </div>
  `;
  root.querySelector("#categories").innerHTML = Object.entries(state.categories.categories).map(([key, value]) =>
    `<div class="row"><code>${escapeHtml(key)}</code><span>${escapeHtml(value.name?.en ?? "")}</span></div>`,
  ).join("");
  root.querySelector("#tags").innerHTML = Object.entries(state.tags.tags).map(([key, value]) =>
    `<div class="row"><code>${escapeHtml(key)}</code><span>${escapeHtml(value.name?.en ?? "")}</span></div>`,
  ).join("");
}

function renderCompare(root) {
  if (state.buildings.length < 2) {
    root.innerHTML = "<p>At least two buildings are required.</p>";
    return;
  }
  root.innerHTML = `
    <div class="toolbar">
      <select id="compare-a">${state.buildings.map((b) => `<option value="${b.slug}">${escapeHtml(buildingName(b))}</option>`).join("")}</select>
      <select id="compare-b">${state.buildings.slice(1).map((b) => `<option value="${b.slug}" selected>${escapeHtml(buildingName(b))}</option>`).join("")}</select>
    </div>
    <div class="card-layout" id="compare-grid"></div>
  `;
  const draw = () => {
    const grid = root.querySelector("#compare-grid");
    const values = [root.querySelector("#compare-a").value, root.querySelector("#compare-b").value].map((slug) =>
      state.buildings.find((building) => building.slug === slug),
    );
    grid.innerHTML = values.map((building) => `
      <article class="card">
        <div class="scene-shell"><canvas class="compare-canvas" data-slug="${escapeHtml(building.slug)}"></canvas></div>
        <div class="card-body"><div class="card-title">${escapeHtml(buildingName(building))}</div><pre>${escapeHtml(JSON.stringify(building.resolved, null, 2))}</pre></div>
      </article>
    `).join("");
    grid.querySelectorAll(".compare-canvas").forEach((canvas) => {
      const building = state.buildings.find((item) => item.slug === canvas.dataset.slug);
      mountStudioScene(building, canvas).catch(() => {});
    });
  };
  root.querySelectorAll("select").forEach((element) => element.addEventListener("change", draw));
  draw();
}

async function buildCatalog() {
  document.getElementById("studio-status").textContent = "Building catalog...";
  try {
    await api("/api/build", { method: "POST", body: "{}" });
    document.getElementById("studio-status").textContent = "Catalog built";
    await reloadState();
  } catch (error) {
    document.getElementById("studio-status").textContent = error.body?.stderr || error.message;
  }
}

async function reloadState() {
  state = await api("/api/state");
  render();
}

async function mountStudioScene(building, canvasOrId) {
  const canvas = typeof canvasOrId === "string"
    ? document.getElementById(canvasOrId)
    : canvasOrId;
  if (!canvas || !building) return;
  const { Engine, Scene, ArcRotateCamera, Vector3, HemisphericLight, DirectionalLight,
    MeshBuilder, StandardMaterial, Color3, SceneLoader, PointerEventTypes } =
    await import("@babylonjs/core");
  await import("@babylonjs/loaders/glTF/index.js");

  const engine = new Engine(canvas, true, {
    preserveDrawingBuffer: true,
    antialias: true,
  });
  const scene = new Scene(engine);
  scene.clearColor = new Color3(0.055, 0.07, 0.09).toColor4();
  const camera = new ArcRotateCamera(
    "studio-camera",
    Math.PI / 4,
    Math.PI / 3,
    30,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  camera.lowerRadiusLimit = 8;
  camera.upperRadiusLimit = 80;
  camera.wheelPrecision = 20;

  new HemisphericLight("studio-hemi", new Vector3(0, 1, 0), scene).intensity = 0.9;
  const sun = new DirectionalLight("studio-sun", new Vector3(-1, -2, -1), scene);
  sun.position = new Vector3(20, 30, 20);
  sun.intensity = 1.1;

  const ground = MeshBuilder.CreateGround("studio-grid-ground", {
    width: 40,
    height: 40,
    subdivisions: 16,
  }, scene);
  const groundMaterial = new StandardMaterial("studio-grid-material", scene);
  groundMaterial.diffuseColor = new Color3(0.12, 0.16, 0.19);
  groundMaterial.alpha = 0.7;
  ground.material = groundMaterial;

  const gridSize = 40;
  for (let index = -gridSize / 2; index <= gridSize / 2; index += 1) {
    const major = index % 5 === 0;
    const color = major ? new Color3(0.38, 0.46, 0.53) : new Color3(0.22, 0.27, 0.31);
    const x = MeshBuilder.CreateLines(`grid-x-${index}`, {
      points: [new Vector3(index, 0.03, -gridSize / 2), new Vector3(index, 0.03, gridSize / 2)],
    }, scene);
    x.color = color;
    const z = MeshBuilder.CreateLines(`grid-z-${index}`, {
      points: [new Vector3(-gridSize / 2, 0.03, index), new Vector3(gridSize / 2, 0.03, index)],
    }, scene);
    z.color = color;
  }

  let lodLevel = 0;
  let modelMeshes = [];
  const lodInfo = document.querySelector(canvas.id === "studio-canvas"
    ? "#lod-info"
    : null);

  function updateLod(level) {
    lodLevel = level;
    for (const mesh of modelMeshes) {
      const name = `${mesh.name} ${mesh.parent?.name ?? ""}`;
      if (level === 1) {
        mesh.setEnabled(name.includes("LOD1") || (!name.includes("LOD0") && !name.includes("LOD2")));
      } else if (level === 2) {
        mesh.setEnabled(name.includes("LOD2") || (!name.includes("LOD0") && !name.includes("LOD1")));
      } else {
        mesh.setEnabled(name.includes("LOD0") || (!name.includes("LOD1") && !name.includes("LOD2")));
      }
    }
    const triangles = modelMeshes
      .filter((mesh) => mesh.isEnabled())
      .reduce((sum, mesh) => {
        const indices = mesh.getTotalIndices?.() ?? 0;
        if (indices > 0) return sum + indices / 3;
        const vertices = mesh.getTotalVertices?.() ?? 0;
        return sum + vertices / 3;
      }, 0);
    const metadataTriangles = building.asset?.lods?.find(
      (lod) => lod.node === `LOD${level}`,
    )?.tris;
    const rounded = metadataTriangles ?? Math.round(triangles);
    if (lodInfo) {
      lodInfo.textContent = `LOD${level} · ${rounded} triangles`;
      lodInfo.dataset.triangles = String(rounded);
    }
  }

  if (canvas.id === "studio-canvas") {
    for (const button of document.querySelectorAll("[data-lod]")) {
      button.addEventListener("click", () => updateLod(Number(button.dataset.lod)));
    }
  }
  updateLod(0);

  try {
    const result = await Promise.race([
      SceneLoader.LoadAssetContainerAsync(
        `/api/model/${encodeURIComponent(building.slug)}/`,
        "model.glb",
        scene,
        null,
        ".glb",
      ),
      new Promise((_, reject) => setTimeout(() => reject(new Error("model load timeout")), 12000)),
    ]);
    result.addAllToScene();
    modelMeshes = result.meshes.filter((mesh) => mesh.name !== "__root__");
    updateLod(lodLevel);
  } catch {
    const placeholder = MeshBuilder.CreateBox("studio-model-placeholder", {
      width: 8,
      height: 6,
      depth: 8,
    }, scene);
    placeholder.position.y = 3;
    const placeholderMaterial = new StandardMaterial("studio-model-placeholder-material", scene);
    placeholderMaterial.diffuseColor = new Color3(0.55, 0.62, 0.68);
    placeholder.material = placeholderMaterial;
  }

  let propCount = 0;
  try {
    const lotProps = await fetch(`/api/lotprops/${encodeURIComponent(building.slug)}`).then((response) => response.json());
    const entries = Array.isArray(lotProps)
      ? lotProps
      : (lotProps.props ?? lotProps.lot_props ?? []);
    for (const [index, prop] of entries.slice(0, 200).entries()) {
      let x = 0;
      let z = 0;
      if (Array.isArray(prop.pos_px)) {
        x = prop.pos_px[0] / 32 * 10 - 5;
        z = prop.pos_px[1] / 32 * 10 - 5;
      } else if (Array.isArray(prop.cell)) {
        x = prop.cell[0] * 2.5 - 5;
        z = prop.cell[1] * 2.5 - 5;
      }
      const propMesh = prop.kind === "parking"
        ? MeshBuilder.CreateBox(`studio-prop-${index}`, { width: 1.4, height: .3, depth: 2.4 }, scene)
        : MeshBuilder.CreateCylinder(`studio-prop-${index}`, { height: 1.8, diameter: .8, tessellation: 8 }, scene);
      propMesh.position.set(x, 0.9, z);
      const propMaterial = new StandardMaterial(`studio-prop-material-${index}`, scene);
      propMaterial.diffuseColor = prop.kind === "parking"
        ? new Color3(0.22, 0.42, 0.68)
        : new Color3(0.25, 0.58, 0.35);
      propMesh.material = propMaterial;
      propCount += 1;
    }
  } catch {
    propCount = 0;
  }
  const propInfo = document.querySelector(canvas.id === "studio-canvas"
    ? "#prop-info"
    : null);
  if (propInfo) {
    propInfo.textContent = `Props: ${propCount}`;
    propInfo.dataset.props = String(propCount);
  }

  const radiusMeshes = [];
  let draggingRadius = null;
  const influence = building.resolved?.influence ?? building.gameplay?.influence ?? [];
  for (const [index, item] of influence.entries()) {
    if (!Object.hasOwn(item, "radius_tiles")) continue;
    const radius = Number(item.radius_tiles ?? 1);
    const ring = MeshBuilder.CreateCylinder(`influence-radius-${index}`, {
      height: 0.04,
      diameter: 2,
      tessellation: 64,
    }, scene);
    ring.position.y = 0.12;
    ring.scaling.set(radius, 1, radius);
    const ringMaterial = new StandardMaterial(`influence-radius-material-${index}`, scene);
    ringMaterial.diffuseColor = item.kind === "noise"
      ? new Color3(0.95, 0.55, 0.25)
      : new Color3(0.25, 0.58, 0.95);
    ringMaterial.alpha = 0.28;
    ringMaterial.backFaceCulling = false;
    ring.material = ringMaterial;
    ringMeshesByKind(radiusMeshes, ring, index, item);
  }

  if (canvas.id === "studio-canvas") {
    scene.onPointerObservable.add((pointerInfo) => {
      if (pointerInfo.type === PointerEventTypes.POINTERDOWN) {
        draggingRadius = radiusMeshes[0] ?? null;
      } else if (pointerInfo.type === PointerEventTypes.POINTERUP) {
        draggingRadius = null;
      } else if (pointerInfo.type === PointerEventTypes.POINTERMOVE && draggingRadius) {
        const picked = scene.pick(scene.pointerX, scene.pointerY);
        if (picked?.pickedPoint) {
          const radius = Math.max(1, Math.round(Math.sqrt(
            picked.pickedPoint.x ** 2 + picked.pickedPoint.z ** 2,
          ) / 2.5));
          draggingRadius.mesh.scaling.set(radius, 1, radius);
          updateRadiusJson(draggingRadius.index, radius);
        }
      }
    });
  }

  engine.runRenderLoop(() => scene.render());
  const resize = () => engine.resize();
  window.addEventListener("resize", resize);
  return { scene, engine, camera, updateLod };
}

function ringMeshesByKind(list, mesh, index, item) {
  list.push({ mesh, index, item });
}

function updateRadiusJson(index, radius) {
  const value = safeJson(localJson);
  if (!value) return;
  if (!Array.isArray(value.influence)) value.influence = [];
  if (!value.influence[index]) value.influence[index] = { kind: "influence" };
  value.influence[index].radius_tiles = radius;
  localJson = JSON.stringify(value, null, 2);
  const ringControl = document.querySelector(`[data-path="influence.${index}.radius_tiles"]`);
  if (ringControl) ringControl.value = String(radius);
  document.getElementById("studio-status")?.replaceChildren(document.createTextNode(`Radius ${radius} tiles`));
}

(async () => {
  renderShell();
  await reloadState();
  const events = new EventSource("/api/events");
  events.addEventListener("change", () => reloadState());
  events.addEventListener("rename", () => reloadState());
  events.addEventListener("build", () => reloadState());
})();
