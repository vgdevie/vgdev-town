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
}) {
  const { final_version: version, status, schema_gaps: gaps } = result;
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
  return `<article id="${escape(id)}">
  <h2>${escape(id)}</h2>
  <p>Статус: <code>${escape(status)}</code>${version ? ` · v${escape(version)}` : ""}</p>
  <div class="comparison">
    ${figure("Оригинал", original)}
    ${figure(camera ? `Рендер ref — ${camera.name}` : "Рендер ref — стандартная изометрия", renders.ref)}
  </div>
  <section><h3>Четыре стороны</h3><div class="sides">
    ${[
      ["n", "Север"],
      ["e", "Восток"],
      ["s", "Юг"],
      ["w", "Запад"],
    ]
      .map(([side, label]) => figure(label, renders[side]))
      .join("\n")}
  </div></section>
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
  .comparison, .sides { display: grid; gap: 1rem; }
  .comparison { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .comparison figure { display: flex; flex-direction: column; }
  .sides { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  img { display: block; width: 100%; object-fit: contain; background: #80808022; border-radius: .4rem; }
  .comparison img { height: min(62vh, 42vw); margin-top: auto; }
  article + article { border-top: 1px solid; margin-top: 2rem; }
  section { margin-block: 1.5rem; }
  details { margin-block: .5rem; }
  summary { cursor: pointer; }
  pre { overflow: auto; max-height: 28rem; padding: 1rem; background: #80808022; }
  .empty { font-style: italic; }
  .remark { white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 40rem) { .sides { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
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
