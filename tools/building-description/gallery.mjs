const confidenceThreshold = 0.6;
const noData = '<p class="empty">нет данных</p>';
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
const json = (value) => `<pre>${escape(JSON.stringify(value, null, 2))}</pre>`;
const details = (title, body) =>
  `<details><summary>${title}</summary>${body}</details>`;
const list = (items, format, empty) =>
  items?.length
    ? `<ul>${items.map((item) => `<li>${format(item)}</li>`).join("")}</ul>`
    : empty;

function figure(label, url) {
  return `<figure><figcaption>${escape(label)}</figcaption>${
    url ? `<img src="${escape(url)}" alt="${escape(label)}">` : noData
  }</figure>`;
}

function inferredPaths(description, path = "") {
  if (!description || typeof description !== "object") return [];
  return [
    ...(description.inferred === true ? [path] : []),
    ...Object.entries(description).flatMap(([key, child]) =>
      inferredPaths(
        child,
        [path, path === "masses" ? (child?.id ?? key) : key]
          .filter(Boolean)
          .join("."),
      ),
    ),
  ];
}

function lodSection(renders, validator) {
  const { lod, errors } = validator ?? {};
  const table = lod?.lods?.length
    ? `<div class="budget-table"><table>
    <caption>Бюджеты уровней детализации</caption>
    <thead><tr><th>Уровень</th><th>Треугольники</th><th>Меши</th><th>Материалы</th><th>Текстуры</th></tr></thead>
    <tbody>${lod.lods
      .map(({ node, tris, meshes, materials, textures }, index) => {
        const budget = lod.budgets[index];
        const cell = (value, limit, metric) => {
          const exceeded = errors.some(
            ({ path, code }) =>
              path === `/lods/${node}/${metric}` &&
              (code.endsWith("_BUDGET") || code === "LOD1_SURFACE_TEXTURE"),
          );
          return `<td>${escape(value)}${
            limit === undefined
              ? ""
              : ` / ${escape(limit)} — <strong>${exceeded ? "превышено" : "в норме"}</strong>`
          }</td>`;
        };
        const sizes = Object.entries(textures)
          .map(([name, size]) => `${name} ${size.join("×")}`)
          .join(", ");
        return `<tr><th scope="row">${escape(node)}</th>
        ${cell(tris, budget.tris, "tris")}${cell(meshes, budget.meshes, "meshes")}
        ${cell(materials, budget.materials, "materials")}
        ${cell(sizes || "0", budget.textureSize?.join("×") ?? budget.textures, "textures")}
      </tr>`;
      })
      .join("")}</tbody>
  </table></div>`
    : noData;
  const farLabels = {
    silhouette: "есть силуэт",
    lod1_instances: "есть упрощённые инстансы",
  };
  const farLabel = lod?.far_view_heights
    ? `Дальний зум без увеличения: LOD1 — ${lod.far_view_heights[0]} м слева, LOD2 — ${lod.far_view_heights[1]} м справа (предварительный порог)`
    : "Дальний зум без увеличения";
  return `<section class="lod-review"><h3>Уровни детализации</h3>
    <div class="lod-views">${figure("LOD0", renders.ref)}${figure("LOD1", renders.lod1)}${figure("LOD2", renders.lod2)}</div>
    <div class="far-view">
      ${figure(farLabel, renders.far)}
      ${renders.far ? `<a href="${escape(renders.far)}">Открыть кадр в исходном размере</a>` : ""}
    </div>
    ${table}
    <h4>Дальние представления пропсов участка</h4>
    ${
      lod
        ? list(
            lod.lot_props,
            ({ prop, far }) =>
              `<code>${escape(prop)}</code> — ${farLabels[far] ?? "нет дальнего представления"}`,
            "<p>На участке нет пропсов.</p>",
          )
        : noData
    }
  </section>`;
}

function card({
  id,
  result,
  original,
  renders,
  camera,
  description,
  critic,
  validator,
  rejection,
  bundle,
  notesHints,
  visualRenders,
}) {
  const { final_version: version, status, schema_gaps: gaps } = result;
  const models = result.models ?? {};
  const inferred = inferredPaths(description);
  const low = Object.entries(description?.confidence ?? {}).filter(
    ([, score]) => score < confidenceThreshold,
  );
  const findings = critic
    ? `<p>Версия: v${escape(critic.version)} · ${escape(critic.verdict)}</p>${list(
        critic.findings,
        ({ field, severity, observed, expected }) =>
          `<strong>${escape(field)}</strong> (${escape(severity)}): ${escape(observed)} → ${escape(expected)}`,
        "<p>Замечаний нет.</p>",
      )}`
    : noData;
  const modelRoute = result.route === "model" || result.route === "images";
  const showNight = modelRoute && Boolean(renders.night);
  const comparison =
    showNight && visualRenders
      ? " four-frames"
      : showNight || visualRenders
        ? " triptych"
        : "";
  return `<article id="${escape(id)}">
  <h2>${escape(id)}</h2>
  <p>Статус: <code>${escape(status)}</code>${version ? ` · v${escape(version)}` : ""}${result.route === "images" ? ` · по картинкам, итераций моделирования: ${escape(result.modeling_iterations)}` : ""}</p>
  <section><h3>Модели</h3><p>Строитель: ${escape(models.builder ?? "не указана")} · Критик: ${escape(models.critic ?? "не указана")}</p></section>
  <div class="comparison${comparison}">
    ${figure("Оригинал", original)}
    ${visualRenders ? figure(modelRoute ? "До стилизации · visual.glb" : "Модель-референс · visual.glb", visualRenders.ref) : ""}
    ${figure(modelRoute ? "После стилизации" : camera ? `Рендер ref — ${camera.name}` : "Рендер ref — стандартная изометрия", renders.ref)}
    ${showNight ? figure("Ночь · только свет окон", renders.night) : ""}
  </div>
  ${
    bundle
      ? `<section><h3>Допущения автора модели</h3>
    ${list([...(notesHints?.assumptions ?? []), ...(notesHints?.approximations ?? [])], escape, noData)}
    <h4>Предупреждения по пакету</h4>
    ${list(bundle.warnings, escape, "<p>Нет.</p>")}
  </section>`
      : ""
  }
  <section><h3>Четыре стороны</h3><div class="sides${visualRenders ? " paired" : ""}">
    ${[
      ["n", "Север"],
      ["e", "Восток"],
      ["s", "Юг"],
      ["w", "Запад"],
    ]
      .map(([side, label]) =>
        visualRenders
          ? `<div class="facade-pair">${figure(`${label} · visual`, visualRenders[side])}${figure(`${label} · наша версия`, renders[side])}</div>`
          : figure(label, renders[side]),
      )
      .join("\n")}
  </div></section>
  ${lodSection(renders, validator)}
  <section><h3>Находки критика</h3>${findings}</section>
  <section><h3>Пробелы схемы (schema_gaps)</h3>${list(
    gaps,
    ({ field, impact, observed, workaround }) =>
      `<strong>${escape(field)}</strong> (${escape(impact)}): ${escape(observed)} · Обход: ${escape(workaround)}`,
    "<p>Пробелы не зарегистрированы.</p>",
  )}</section>
  <section><h3>Отчёт валидатора</h3>${
    validator
      ? `<h4>Ошибки</h4>${issues(validator.errors)}<h4>Предупреждения</h4>${issues(validator.warnings)}${details("Полный отчёт", json(validator))}`
      : noData
  }</section>
  <section><h3>Описание</h3>${
    description
      ? `${details(
          "Достроенные поля (inferred)",
          list(
            inferred,
            (path) => `<mark>${escape(path)}</mark>`,
            "<p>Нет отмеченных полей.</p>",
          ),
        )}
       ${details(
         "Низкая уверенность (confidence &lt; 0,6)",
         list(
           low,
           ([path, score]) => `<mark>${escape(path)}: ${escape(score)}</mark>`,
           "<p>Нет отмеченных полей.</p>",
         ),
       )}
       ${details("Полное описание", json(description))}`
      : noData
  }</section>
  <section><h3>Решение</h3>${rejection ? `<p class="remark">${escape(rejection)}</p>` : ""}
    <p>Принять: <code>pnpm building accept ${escape(id)}</code></p>
    <p>Вернуть: <code>pnpm building reject ${escape(id)} "замечание"</code></p>
  </section>
</article>`;
}

function issues(items) {
  return list(
    items,
    ({ code, path, message }) =>
      `<code>${escape(code)}</code> ${escape(path)} — ${escape(message)}`,
    "<p>Нет.</p>",
  );
}

export function galleryHtml(cards) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Галерея утверждения зданий</title>
<style>
  :root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
  body { max-width: 100rem; margin: auto; padding: 1rem clamp(.75rem, 3vw, 2.5rem); }
  figure { margin: 0; min-width: 0; }
  figcaption { font-weight: 600; margin-bottom: .35rem; }
  .comparison, .sides, .lod-views { display: grid; gap: 1rem; }
  .comparison { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .triptych { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .four-frames { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .comparison figure { display: flex; flex-direction: column; }
  .sides { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .sides.paired { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .facade-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; }
  .lod-views { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  img { display: block; width: 100%; object-fit: contain; background: #80808022; border-radius: .4rem; }
  .far-view { margin-block: 1rem; }
  .far-view img { width: auto; max-width: 100%; }
  .budget-table { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  caption { text-align: left; font-weight: 600; }
  th, td { padding: .35rem .6rem; border-bottom: 1px solid #80808066; text-align: left; }
  .comparison img { height: min(62vh, 42vw); margin-top: auto; }
  article + article { border-top: 1px solid; margin-top: 2rem; }
  section { margin-block: 1.5rem; }
  details { margin-block: .5rem; }
  summary { cursor: pointer; }
  pre { overflow: auto; max-height: 28rem; padding: 1rem; background: #80808022; }
  .empty { font-style: italic; }
  .remark { white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 40rem) { .sides, .lod-views { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 64rem) { .four-frames { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 40rem) { .sides.paired, .triptych, .four-frames { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
<h1>Галерея утверждения зданий</h1>
${
  cards.length > 1
    ? `<nav aria-label="Здания">${list(
        cards,
        ({ id }) => `<a href="#${escape(id)}">${escape(id)}</a>`,
        noData,
      )}</nav>`
    : ""
}
${cards.length ? cards.map(card).join("\n") : "<p>Нет рабочих папок зданий.</p>"}
</main>
</body>
</html>
`;
}
