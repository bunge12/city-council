// The interface's icons (M5.5-16, #669): SVG in code, no image file. The
// general ones come from Lucide (https://lucide.dev, ISC License, credited
// in the README) through `lucide-react`. Where Lucide has none that fits,
// for the road types, the drawing modes, the road tool, the bulldozer and
// the underground view, the icon is drawn here on Lucide's grid and in its
// stroke: 24 units square, a 2 unit stroke with round caps and joins, no
// fill (#672).
//
// An icon is never a button's only name. `IconLabel` keeps the button's
// words in the page, hidden from sight where the icon stands in for them,
// so the button's accessible name, its text and its tooltip stay what they
// were and the walkthroughs and a screen reader still find it by name.

import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BadgeDollarSign,
  Briefcase,
  Brush,
  Building,
  BuildingComplex,
  Bug,
  CarFront,
  ChartLine,
  CircleArrowUp,
  Eraser,
  Factory,
  Gem,
  Grid3x3,
  House,
  LandPlot,
  Landmark,
  PaintBucket,
  PencilRuler,
  ScrollText,
  Settings,
  Store,
  Waypoints,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react";

/** The road tool: a road running away from the viewer, its centre line dashed. */
export const RoadIcon = createLucideIcon("cc-road", [
  ["path", { d: "M4 21 9 3", key: "a" }],
  ["path", { d: "M20 21 15 3", key: "b" }],
  ["path", { d: "M12 4v2", key: "c" }],
  ["path", { d: "M12 10v3", key: "d" }],
  ["path", { d: "M12 17v4", key: "e" }],
]);

/** The bulldozer: a tracked machine pushing a blade. */
export const BulldozerIcon = createLucideIcon("cc-bulldozer", [
  ["rect", { x: "2", y: "16", width: "14", height: "5", rx: "2.5", key: "a" }],
  ["path", { d: "M4 16v-4h9l1.5 4", key: "b" }],
  ["path", { d: "M6 12V7h4l1 5", key: "c" }],
  ["path", { d: "M16 15h3", key: "d" }],
  ["path", { d: "M19 9q3 5 0 12", key: "e" }],
]);

/** The underground view: the ground's line, and a tunnel's mouth under it. */
export const UndergroundIcon = createLucideIcon("cc-underground", [
  ["path", { d: "M2 7h20", key: "a" }],
  ["path", { d: "M3 21h18", key: "b" }],
  ["path", { d: "M6 21v-5a6 6 0 0 1 12 0v5", key: "c" }],
]);

/** A street: two edges and a dashed centre line. */
export const StreetIcon = createLucideIcon("cc-street", [
  ["path", { d: "M5 3v18", key: "a" }],
  ["path", { d: "M19 3v18", key: "b" }],
  ["path", { d: "M12 4v3", key: "c" }],
  ["path", { d: "M12 10.5v3", key: "d" }],
  ["path", { d: "M12 17v3", key: "e" }],
]);

/** An avenue: two carriageways either side of a median. */
export const AvenueIcon = createLucideIcon("cc-avenue", [
  ["path", { d: "M3 3v18", key: "a" }],
  ["path", { d: "M21 3v18", key: "b" }],
  ["path", { d: "M10.5 3v18", key: "c" }],
  ["path", { d: "M13.5 3v18", key: "d" }],
]);

/** A one-way street: two edges and the arrow its traffic follows. */
export const OneWayIcon = createLucideIcon("cc-one-way", [
  ["path", { d: "M5 3v18", key: "a" }],
  ["path", { d: "M19 3v18", key: "b" }],
  ["path", { d: "M12 18V7", key: "c" }],
  ["path", { d: "m8.5 10.5 3.5-3.5 3.5 3.5", key: "d" }],
]);

/** A highway: wide, its median solid and its lanes dashed. */
export const HighwayIcon = createLucideIcon("cc-highway", [
  ["path", { d: "M2 3v18", key: "a" }],
  ["path", { d: "M22 3v18", key: "b" }],
  ["path", { d: "M12 3v18", key: "c" }],
  ["path", { d: "M7 4v3", key: "d" }],
  ["path", { d: "M7 10.5v3", key: "e" }],
  ["path", { d: "M7 17v3", key: "f" }],
  ["path", { d: "M17 4v3", key: "g" }],
  ["path", { d: "M17 10.5v3", key: "h" }],
  ["path", { d: "M17 17v3", key: "i" }],
]);

/** A highway ramp: a road, and a lane curving off it. */
export const RampIcon = createLucideIcon("cc-ramp", [
  ["path", { d: "M4 3v18", key: "a" }],
  ["path", { d: "M10 3v18", key: "b" }],
  ["path", { d: "M10 13c0-4 4-8 11-10", key: "c" }],
  ["path", { d: "M14 21c0-5 2-9 7-11", key: "d" }],
]);

/** Straight: one line between two points. */
export const StraightIcon = createLucideIcon("cc-straight", [
  ["circle", { cx: "5", cy: "19", r: "2", key: "a" }],
  ["circle", { cx: "19", cy: "5", r: "2", key: "b" }],
  ["path", { d: "M6.5 17.5 17.5 6.5", key: "c" }],
]);

/** Curved: a bend between two points. */
export const CurvedIcon = createLucideIcon("cc-curved", [
  ["circle", { cx: "5", cy: "19", r: "2", key: "a" }],
  ["circle", { cx: "19", cy: "5", r: "2", key: "b" }],
  ["path", { d: "M5 17C5 10 10 5 17 5", key: "c" }],
]);

/** The icon for each road type, by the id the road tool uses. */
export const ROAD_TYPE_ICONS: Record<string, LucideIcon> = {
  street: StreetIcon,
  avenue: AvenueIcon,
  oneWay: OneWayIcon,
  highway: HighwayIcon,
  highwayRamp: RampIcon,
};

/** The icon for each drawing mode, and the grid's. */
export const DRAW_MODE_ICONS: Record<string, LucideIcon> = {
  straight: StraightIcon,
  curved: CurvedIcon,
  continuous: Waypoints,
  grid: Grid3x3,
};

/** The icon for each zone, by its id in the zoning balance. */
export const ZONE_ICONS: Record<string, LucideIcon> = {
  residential: House,
  commercial: Store,
  office: Briefcase,
  industrial: Factory,
  mixed: Building,
};

/** The icon for each overlay, by its id in overlays.ts. */
export const OVERLAY_ICONS: Record<string, LucideIcon> = {
  landValue: Gem,
  budget: BadgeDollarSign,
  traffic: CarFront,
};

export const ICONS = {
  road: RoadIcon,
  bulldoze: BulldozerIcon,
  zone: LandPlot,
  plan: PencilRuler,
  landmark: Landmark,
  underground: UndergroundIcon,
  upgrade: CircleArrowUp,
  lower: ArrowDownToLine,
  raise: ArrowUpFromLine,
  erase: Eraser,
  fill: PaintBucket,
  brush: Brush,
  stats: ChartLine,
  settings: Settings,
  city: BuildingComplex,
  log: ScrollText,
  debug: Bug,
} as const satisfies Record<string, LucideIcon>;

/**
 * An icon and the words it goes with. With `hideLabel` the words are
 * hidden from sight but stay the button's name, for a button whose tooltip
 * says what it is; without, they show beside the icon.
 */
export function IconLabel({ icon: Icon, label, hideLabel = false }: { icon: LucideIcon | undefined; label: string; hideLabel?: boolean }) {
  return (
    <>
      {Icon && <Icon className="icon" aria-hidden="true" focusable="false" />}
      <span className={hideLabel ? "label visually-hidden" : "label"}>{label}</span>
    </>
  );
}
