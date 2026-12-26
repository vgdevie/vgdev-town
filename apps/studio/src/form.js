// Building card form, generated from the building-gameplay schema.
// An empty control removes the override, so the category default applies.
import schema from "../../../packages/shared/schemas/gameplay/building.schema.json";
import { resolveGameplay } from "../../../tools/catalog/gameplay.mjs";

const SECTIONS = [
  ["building", "Building"],
  ["zoning", "Zoning"],
  ["population", "Population"],
  ["capacity", "Capacity"],
  ["trips", "Trips per day"],
];

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function getByPath(target, path) {
  return path.split(".").reduce((cursor, key) => cursor?.[key], target);
}

export function setByPath(target, path, value) {
  const parts = path.split(".");
  const parents = [target];
  for (const key of parts.slice(0, -1)) parents.push((parents.at(-1)[key] ??= {}));
  if (value !== undefined) {
    parents.at(-1)[parts.at(-1)] = value;
    return;
  }
  delete parents.at(-1)[parts.at(-1)];
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    if (Object.keys(parents[index + 1]).length) break;
    delete parents[index][parts[index]];
  }
}

function describeInherited(value) {
  if (value === undefined) return "—";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/**
 * @param context {{ categories: object, tags: object, read: () => object,
 *   write: (value: object) => void, onRadius: (index: number, radius: number) => void }}
 */
export function buildForm(root, context) {
  const { categories, tags, read, write } = context;
  const refreshers = [];
  const resolved = () => resolveGameplay(read(), categories);
  const commit = (path, next) => {
    const value = read();
    setByPath(value, path, next);
    write(value);
    refreshers.forEach((refresh) => refresh());
  };

  const row = (label, control, parent = root) => {
    parent.append(element("div", { className: "field" }, element("label", { textContent: label }), control));
  };

  const select = (path, options, parent, label) => {
    const control = element("select");
    control.dataset.path = path;
    control.append(...options.map((option) => element("option", { value: option, textContent: option })));
    control.value = getByPath(read(), path) ?? "";
    control.addEventListener("change", () => commit(path, control.value));
    row(label, control, parent);
  };

  const number = (path, label, parent, rules) => {
    const control = element("input", { type: "number", min: rules.minimum ?? 0, step: rules.type === "integer" ? 1 : "any" });
    if (rules.maximum !== undefined) control.max = rules.maximum;
    control.dataset.path = path;
    control.value = getByPath(read(), path) ?? "";
    control.addEventListener("input", () => commit(path, control.value === "" ? undefined : Number(control.value)));
    refreshers.push(() => {
      control.placeholder = describeInherited(getByPath(resolved(), path));
    });
    row(label, control, parent);
  };

  const boolean = (path, label, parent) => {
    const inherit = element("option", { value: "" });
    const control = element("select", {}, inherit, element("option", { value: "true", textContent: "yes" }), element("option", { value: "false", textContent: "no" }));
    control.dataset.path = path;
    control.value = String(getByPath(read(), path) ?? "");
    control.addEventListener("change", () => commit(path, control.value === "" ? undefined : control.value === "true"));
    refreshers.push(() => {
      const fallback = resolveGameplay({ ...read(), [path]: undefined }, categories)[path];
      inherit.textContent = `inherited (${fallback ? "yes" : "no"})`;
    });
    row(label, control, parent);
  };

  const checks = (path, label, options, parent) => {
    const group = element("div", { className: "checks" });
    group.dataset.path = path;
    const boxes = options.map((option) => {
      const box = element("input", { type: "checkbox", value: option, checked: getByPath(read(), path)?.includes(option) ?? false });
      group.append(element("label", {}, box, ` ${option}`));
      box.addEventListener("change", () => {
        const next = boxes.filter((item) => item.checked).map((item) => item.value);
        commit(path, next.length ? next : undefined);
      });
      return box;
    });
    const hint = element("small");
    group.append(hint);
    refreshers.push(() => {
      hint.textContent = getByPath(read(), path) ? "" : `inherited: ${describeInherited(getByPath(resolved(), path))}`;
    });
    row(label, group, parent);
  };

  for (const key of ["en", "uk"]) {
    const control = element("input", { value: read().name?.[key] ?? "" });
    control.dataset.path = `name.${key}`;
    control.addEventListener("input", () => commit(`name.${key}`, control.value || undefined));
    row(`name (${key})`, control);
  }
  select("status", schema.properties.status.enum, root, "status");
  select("category", Object.keys(categories.categories), root, "category");
  const tagControl = element("select", { multiple: true });
  tagControl.dataset.path = "tags";
  tagControl.append(...Object.keys(tags.tags).map((tag) => element("option", { textContent: tag, selected: read().tags?.includes(tag) ?? false })));
  tagControl.addEventListener("change", () => commit("tags", [...tagControl.selectedOptions].map((option) => option.value)));
  row("tags", tagControl);

  const sections = new Map(SECTIONS.map(([key, title]) => [key, element("fieldset", {}, element("legend", { textContent: title }))]));
  root.append(...sections.values());

  for (const [key, rules] of Object.entries(schema.properties)) {
    const group = sections.get(rules["x-group"]);
    if (!group) continue;
    if (rules.type === "integer") number(key, rules.title, group, rules);
    else if (rules.type === "boolean") boolean(key, rules.title, group);
    else if (rules.type === "array") checks(key, rules.title, rules.items.enum, group);
    else if (rules.properties) {
      for (const [child, childRules] of Object.entries(rules.properties)) {
        number(`${key}.${child}`, `${rules.title}: ${child}`, group, childRules);
      }
    } else if (rules.type === "object") {
      const keys = new Set([...(rules["x-keys"] ?? []), ...Object.keys(resolved()[key] ?? {})]);
      for (const child of keys) number(`${key}.${child}`, child, group, rules.additionalProperties);
    }
  }
  for (const [key, rules] of Object.entries(schema.properties.trip_profile.properties)) {
    if (rules.type === "number") number(`trip_profile.${key}`, key, sections.get("trips"), rules);
  }
  sections.get("trips").append(element("small", { textContent: "Empty residents/jobs are summed from the population block; other empty values come from the category." }));

  for (const [index, influence] of (resolved().influence ?? []).entries()) {
    if (!Object.hasOwn(influence, "radius_tiles")) continue;
    const range = element("input", { type: "range", min: 1, max: 60, step: 1 });
    range.dataset.path = `influence.${index}.radius_tiles`;
    range.value = influence.radius_tiles;
    const readout = element("output", { className: "range-value", textContent: `${range.value} tiles` });
    range.addEventListener("input", () => {
      readout.textContent = `${range.value} tiles`;
      context.onRadius(index, Number(range.value));
    });
    row(`${influence.kind ?? "influence"} radius_tiles`, element("div", { className: "range-field" }, range, readout));
  }
  refreshers.forEach((refresh) => refresh());
}
