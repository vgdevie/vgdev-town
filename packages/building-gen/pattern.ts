import type {
  BuildingDescription,
  BuildingMass,
  Facade,
  FacadeSide,
} from "./description.ts";

export interface PatternToken {
  readonly letter: string;
  readonly width: number;
}

export const defaultFacadeModules: Readonly<Record<string, string>> = {
  W: "win_1960_double",
  D: "door_entrance_metal",
  S: "win_shopfront",
  G: "garage_single",
  A: "arch_simple",
};

/** Letters usable without a `modules` entry; `B` is a blank wall bay. */
export const builtInPatternLetters = ["W", "D", "S", "G", "B", "A"] as const;

const tokenPattern = /^([A-Z])(?:@([1-9][0-9]*))?(?:\*([1-9][0-9]*))?$/;

/** Expands `X`, `X*n`, `X@w` and `X@w*n` tokens into one entry per bay. */
export function parseFacadePattern(
  pattern: string,
  bayWidth: number,
): PatternToken[] {
  return pattern.split(/\s+/).flatMap((token) => {
    const match = tokenPattern.exec(token);
    if (!match) throw new Error(`Invalid facade pattern token: ${token}`);
    const width = match[2] === undefined ? bayWidth : Number(match[2]);
    return Array.from({ length: Number(match[3] ?? 1) }, () => ({
      letter: match[1],
      width,
    }));
  });
}

/** The facade a mass shows on one side, before `copy_of`/`mirror_of` resolution. */
export function massFacade(
  description: BuildingDescription,
  mass: BuildingMass,
  side: FacadeSide,
): Facade {
  return mass.facades?.[side] ?? description.facades[side];
}

/** Resolves `copy_of`/`mirror_of` within the facades visible on this mass. */
export function resolveMassFacade(
  description: BuildingDescription,
  mass: BuildingMass,
  side: FacadeSide,
): { facade: Facade; mirrored: boolean } {
  // A reference resolves in the scope that defines it: mass or building.
  const own = mass.facades?.[side];
  const lookup = (target: FacadeSide) =>
    own ? massFacade(description, mass, target) : description.facades[target];
  const current = own ?? description.facades[side];
  if (current.copy_of) {
    return { facade: lookup(current.copy_of), mirrored: false };
  }
  if (current.mirror_of) {
    return { facade: lookup(current.mirror_of), mirrored: true };
  }
  return { facade: current, mirrored: false };
}

/** Module id drawn for a pattern letter, or `undefined` for a blank bay. */
export function facadeModuleFor(
  facade: Facade,
  letter: string,
): string | undefined {
  if (facade.modules?.[letter]) return facade.modules[letter];
  if (letter === "B") return undefined;
  if (letter === "W") return facade.window_module ?? defaultFacadeModules.W;
  if (letter === "D") return facade.door_module ?? defaultFacadeModules.D;
  const module = defaultFacadeModules[letter];
  if (!module) {
    throw new Error(`Facade pattern letter "${letter}" has no module`);
  }
  return module;
}

/**
 * Picks the tokens drawn on a wall: all of them when they fit, otherwise the
 * longest central run that fits, dropping the extra token from the end.
 */
export function visibleTokens(
  tokens: readonly PatternToken[],
  wallWidth: number,
): { tokens: PatternToken[]; startX: number } {
  let drawn = tokens.length;
  let first = 0;
  const widthOf = (start: number, count: number) =>
    tokens
      .slice(start, start + count)
      .reduce((sum, { width }) => sum + width, 0);
  while (drawn > 0 && widthOf(first, drawn) > wallWidth) {
    drawn -= 1;
    first = Math.floor((tokens.length - drawn) / 2);
  }
  const visible = tokens.slice(first, first + drawn);
  return {
    tokens: visible,
    startX: Math.floor((wallWidth - widthOf(first, drawn)) / 2),
  };
}
