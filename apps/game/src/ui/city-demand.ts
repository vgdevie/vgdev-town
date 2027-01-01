import type { CitySummaryMessage } from "@vgdev/shared";
import { ZONE_COLORS } from "../render/info-layers/registry";
import type { BuildToolsPanel } from "./tools/panel";
import type { UI_STRINGS } from "./strings";
import "./city-demand.css";
import { splitTotal, distribution, sum } from "../population-display";

const zones = [
  "zone-residential-low",
  "zone-commercial-low",
  "zone-office-low",
  "zone-industrial-low",
  "zone-logistics",
] as const;
const colors = [
  ZONE_COLORS[0],
  ZONE_COLORS[3],
  ZONE_COLORS[5],
  ZONE_COLORS[7],
  ZONE_COLORS[9],
];

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  parent: HTMLElement,
  text = "",
) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

export function createCityDemand(
  root: HTMLElement,
  strings: (typeof UI_STRINGS)[keyof typeof UI_STRINGS],
  getTools: () => BuildToolsPanel | undefined,
) {
  const t = strings.demand;
  const badge = element("button", root);
  badge.className = "city-demand";
  badge.hidden = true;
  badge.setAttribute("aria-haspopup", "dialog");
  const population = element("strong", badge);
  const chart = element("span", badge);
  chart.className = "city-demand__chart";
  const dialog = element("dialog", root);
  dialog.className = "demand-details";
  dialog.setAttribute("aria-label", t.title);
  const heading = element("header", dialog);
  element("strong", heading, t.title);
  const close = element("button", heading, "×");
  close.setAttribute("aria-label", t.close);
  close.onclick = () => dialog.close();
  badge.onclick = () => {
    if (!getTools()?.root.inert) dialog.showModal();
  };
  const stats = element("p", dialog);
  const rows = zones.map((tool, i) => {
    const column = element("span", chart);
    const bar = element("i", column);
    bar.style.background = colors[i];
    const row = element("button", dialog);
    row.className = "demand-details__zone";
    row.style.borderInlineStartColor = colors[i];
    element("b", row, strings.tileLabels[tool]);
    const score = element("strong", row);
    const reason = element("small", row);
    const need = element("span", reason);
    const supply = element("span", reason);
    row.onclick = () => {
      dialog.close();
      const tools = getTools();
      tools?.close();
      tools?.setCurrentTool(tool);
    };
    return { column, bar, score, need, supply };
  });
  const table = element("table", dialog);
  const titles = element("tr", element("thead", table));
  for (const title of [t.income, t.homes, t.eligible, t.jobs])
    element("th", titles, title);
  const body = element("tbody", table);
  const levels = t.levels.map((name) => {
    const tr = element("tr", body);
    element("th", tr, name);
    return [element("td", tr), element("td", tr), element("td", tr)];
  });
  const education = element("p", dialog);
  const shortage = element("p", dialog);
  const labels = strings.buildingCard;
  let current: CitySummaryMessage | undefined;
  function select(tool: string | null) {
    const kind = tool?.split("-")[1];
    const indices =
      kind === "mixed"
        ? [0, 1]
        : [zones.findIndex((zone) => zone.split("-")[1] === kind)];
    rows.forEach(({ column }, i) =>
      column.classList.toggle("selected", indices.includes(i)),
    );
    const d = current?.demand;
    if (!d || indices[0] < 0 || !tool?.startsWith("zone-")) return;
    const reasons = indices.map((i) => {
      const delta = d.needed[i] - d.supplied[i];
      return (
        strings.tileLabels[zones[i]] +
        " · " +
        (delta === 0
          ? t.balanced
          : (delta > 0 ? t.more : t.less) + ": " + Math.abs(delta))
      );
    });
    getTools()?.setSubmenuRows([
      { id: "zone-demand", label: reasons.join(" / "), buttons: [] },
    ]);
  }
  return {
    select,
    update(city: CitySummaryMessage) {
      const d = city.demand;
      if (!d) return;
      current = city;
      badge.hidden = false;
      population.textContent = city.population.toLocaleString();
      badge.setAttribute("aria-label", t.title + ": " + population.textContent);
      stats.textContent =
        t.population +
        ": " +
        population.textContent +
        " · " +
        t.rating +
        ": " +
        d.rating +
        "/100 · " +
        t.unemployed +
        ": " +
        d.unemployed;
      rows.forEach(({ column, bar, score, need, supply }, i) => {
        const value = d.values[i];
        bar.style.height = Math.abs(value) / 2 + "%";
        bar.style.top = (value > 0 ? 50 - value / 2 : 50) + "%";
        score.textContent = (value > 0 ? "+" : "") + value;
        column.title = strings.tileLabels[zones[i]] + ": " + score.textContent;
        need.textContent = t.need[i] + ": " + d.needed[i];
        supply.textContent = t.supply[i] + ": " + d.supplied[i];
      });
      levels.forEach(([homes, eligible, jobs], i) => {
        homes.textContent = String(city.freeHousing[i]);
        eligible.textContent = String(d.eligible[i]);
        jobs.textContent = String(d.freeJobs[i]);
      });
      education.textContent =
        d.education && sum(d.education)
          ? labels.schooling +
            ": " +
            distribution(
              labels.qualifications,
              splitTotal(d.education, 100),
              "%",
            )
          : "";
      shortage.textContent = d.shortage
        ? labels.shortage +
          ": " +
          (distribution(
            [labels.any, ...labels.qualifications.slice(1)],
            d.shortage,
          ) || "0")
        : "";
      select(getTools()?.currentTool ?? null);
    },
    dispose() {
      badge.remove();
      dialog.remove();
    },
  };
}
