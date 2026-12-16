export type LotSurfaceKind = "grass" | "paving" | "asphalt";

/** Surface kind of a lot material id; vehicles drive only on `asphalt`. */
export function lotSurfaceKind(material: string): LotSurfaceKind {
  if (/grass|lawn|turf/.test(material)) return "grass";
  if (/pav|tile|stone|brick|plaza/.test(material)) return "paving";
  return "asphalt";
}
