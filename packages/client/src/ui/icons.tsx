// The interface's icons (M5.5-16, #669): SVG in code, no image file. The
// general ones come from Lucide (https://lucide.dev, ISC License, credited
// in the README) through `lucide-react`. Where Lucide has none that fits,
// for the road tool, the bulldozer and the underground view, the icon is
// drawn here on Lucide's grid and in its stroke: 24 units square, a 2 unit
// stroke with round caps and joins, no fill (#672).
//
// An icon is never a button's only name. `IconLabel` keeps the button's
// words in the page, hidden from sight where the icon stands in for them,
// so the button's accessible name, its text and its tooltip stay what they
// were and the walkthroughs and a screen reader still find it by name.

import {
  BadgeDollarSign,
  Bike,
  Briefcase,
  Brush,
  Building,
  BusFront,
  BuildingComplex,
  Bug,
  CarFront,
  ChartLine,
  Download,
  Eraser,
  Factory,
  FolderOpen,
  Gem,
  House,
  LandPlot,
  Landmark,
  Layers,
  PaintBucket,
  Pencil,
  PencilRuler,
  Plus,
  Route,
  Save,
  ScrollText,
  Settings,
  Shuffle,
  Store,
  Truck,
  Upload,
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

/** A bus station: a canopy on posts over a bus. */
export const StationIcon = createLucideIcon("cc-station", [
  ["path", { d: "M2 4h20", key: "a" }],
  ["path", { d: "M4 4v17", key: "b" }],
  ["path", { d: "M20 4v17", key: "c" }],
  ["rect", { x: "8", y: "9", width: "8", height: "10", rx: "1.5", key: "d" }],
  ["path", { d: "M8 14h8", key: "e" }],
  ["path", { d: "M9.5 19v2", key: "f" }],
  ["path", { d: "M14.5 19v2", key: "g" }],
]);

/** The large bus station: two buses side by side under a canopy. */
export const LargeStationIcon = createLucideIcon("cc-large-station", [
  ["path", { d: "M1.5 4h21", key: "a" }],
  ["path", { d: "M12 4v17", key: "b" }],
  ["rect", { x: "2", y: "9", width: "7", height: "10", rx: "1.5", key: "c" }],
  ["path", { d: "M2 14h7", key: "d" }],
  ["rect", { x: "15", y: "9", width: "7", height: "10", rx: "1.5", key: "e" }],
  ["path", { d: "M15 14h7", key: "f" }],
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
  transit: BusFront,
  cycling: Bike,
};

export const ICONS = {
  road: RoadIcon,
  bulldoze: BulldozerIcon,
  zone: LandPlot,
  plan: PencilRuler,
  landmark: Landmark,
  stop: BusFront,
  station: StationIcon,
  largeStation: LargeStationIcon,
  line: Route,
  underground: UndergroundIcon,
  erase: Eraser,
  fill: PaintBucket,
  brush: Brush,
  stats: ChartLine,
  trade: Truck,
  settings: Settings,
  city: BuildingComplex,
  log: ScrollText,
  debug: Bug,
  info: Layers,
  save: Save,
  download: Download,
  import: Upload,
  open: FolderOpen,
  rename: Pencil,
  random: Shuffle,
  newCity: Plus,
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
