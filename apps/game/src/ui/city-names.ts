/** generateCityName: procedural city names from per-language dictionaries, avoiding repeats. */
import { MENU_PLANET } from "@vgdev/shared";

const DICTIONARIES = {
  ru: {
    prefixes: [
      "Ново",
      "Верхне",
      "Старо",
      "Бело",
      "Красно",
      "Светло",
      "Тихо",
      "Озёрно",
      "",
    ],
    roots: [
      "бор",
      "град",
      "дол",
      "речь",
      "мост",
      "холм",
      "луг",
      "яр",
      "клён",
      "дуб",
      "берег",
      "сосн",
      "камен",
      "вольн",
      "ясен",
    ],
    suffixes: [
      "ск",
      "ово",
      "ево",
      "инск",
      "огорск",
      "ец",
      "ки",
      "ное",
      "ополь",
      "ино",
    ],
  },
  en: {
    prefixes: [
      "New ",
      "Old ",
      "North ",
      "South ",
      "Upper ",
      "Port ",
      "East ",
      "West ",
      "",
    ],
    roots: [
      "ash",
      "brook",
      "elm",
      "stone",
      "oak",
      "mill",
      "pine",
      "river",
      "willow",
      "maple",
      "wood",
      "fair",
      "red",
      "clear",
      "silver",
    ],
    suffixes: [
      "ford",
      "ton",
      "field",
      "dale",
      "wick",
      "bury",
      "haven",
      "port",
      "ville",
      "ridge",
    ],
  },
} as const;

export type CityNameLanguage = keyof typeof DICTIONARIES;

const pick = <T>(items: readonly T[], random: () => number): T =>
  items[Math.min(items.length - 1, Math.floor(random() * items.length))]!;

function compose(language: CityNameLanguage, random: () => number): string {
  const words = DICTIONARIES[language];
  const prefix = pick(words.prefixes, random);
  const root = pick(words.roots, random);
  const suffix = pick(words.suffixes, random);
  const body =
    prefix.endsWith(" ") || !prefix
      ? root.charAt(0).toUpperCase() + root.slice(1)
      : root;
  const name = `${prefix}${body}${suffix}`;
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(
    0,
    MENU_PLANET.cityNameMaxLength,
  );
}

/** Procedural city name; avoids existing names when possible. */
export function generateCityName(
  language: CityNameLanguage,
  existing: Iterable<string> = [],
  random: () => number = Math.random,
): string {
  const taken = new Set([...existing].map((name) => name.trim().toLowerCase()));
  let name = compose(language, random);
  for (
    let attempt = 1;
    attempt < MENU_PLANET.cityNameAttempts && taken.has(name.toLowerCase());
    attempt++
  )
    name = compose(language, random);
  return name;
}
