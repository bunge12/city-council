// What the UI can ask of the rest of the page. main.ts builds it. Components
// read sim state through the mirror and change the city only by sending
// commands, which the sim validates (CLAUDE.md rule 2).

import type { CommandResult } from "@city-council/sim";
import type { Preset } from "../render/presets";
import type { SimMirror } from "../protocol/mirror";
import type { SoundSettings } from "../sound/settings";
import type { SaveStatus } from "../save/channel";
import type { SaveClient } from "../save/page";
import type { BlockOverlayController } from "../tools/block-overlay";
import type { BulldozeToolController } from "../tools/bulldoze-tool";
import type { EditToolController } from "../tools/edit-tool";
import type { GridToolController } from "../tools/grid-tool";
import type { RoadToolController } from "../tools/road-tool";
import type { RouteToolController } from "../tools/route-tool";
import type { ZoneToolController } from "../tools/zone-tool";
import type { InterchangeToolController } from "../tools/interchange-tool";
import type { RoundaboutToolController } from "../tools/roundabout-tool";
import type { JunctionToolController } from "../tools/junction-tool";
import type { LandmarkToolController } from "../tools/landmark-tool";
import type { StationToolController } from "../tools/station-tool";
import type { StopToolController } from "../tools/stop-tool";
import type { LineToolController } from "../tools/line-tool";
import type { LineRoutes } from "../tools/line-routes";
import type { TransitUse } from "../tools/transit-use";
import type { PlanDrafter } from "../tools/plan-mode";

/** What a download wrote, for the page and Playwright. */
export interface DownloadedCity {
  fileName: string;
  tick: number;
  /** `hashState` of the city in the file. */
  hash: string;
}

export interface AppServices {
  /** Read-only copy of sim state. */
  mirror: SimMirror;
  saves: SaveClient;
  /** Sends a command, resolves once the sim has applied it or with why not, and records that for the activity log. */
  sendCommand(type: string, payload?: unknown): Promise<CommandResult>;
  saveNow(): Promise<SaveStatus>;
  downloadCity(): Promise<DownloadedCity>;
  /** Imports a city file and reloads to open it, or reports why not. */
  importCityFile(file: File): Promise<void>;
  /** Starts a new city from `seed` and reloads to open it, or reports why not. */
  newCity(name: string, seed: number): Promise<void>;
  /** Reloads into saved city `id`, or reports why not. */
  openCity(id: string): Promise<void>;
  /** Gives the running city a new name. Resolves with null once it has one, or with why not. */
  renameCity(name: string): Promise<string | null>;
  /**
   * Sends `Undo` for this player's newest road or zoning change. A refusal's reason
   * goes in the UI store as `undoNote`, for the build bar to show.
   */
  undo(): Promise<CommandResult>;
  /** The road tool's input handling. Its state is in the UI store. */
  roadTool: RoadToolController;
  /** The grid tool's input handling. Its state is in the UI store too. */
  gridTool: GridToolController;
  /** The bulldoze and upgrade tools' input handling. Their state is in the UI store too. */
  editTool: EditToolController;
  bulldozeTool: BulldozeToolController;
  /** The zone tool's input handling. Its state is in the UI store too. */
  zoneTool: ZoneToolController;
  /** The landmark tool's input handling (M4-17). Its state is in the UI store too. */
  landmarkTool: LandmarkToolController;
  /** The bus stop tool's input handling (M6-05). Its state is in the UI store too. */
  stopTool: StopToolController;
  /** The bus station tool's input handling (M6-24). Its state is in the UI store too. */
  stationTool: StationToolController;
  /** The bus line tool's input handling (M6-06). Its state is in the UI store too. */
  lineTool: LineToolController;
  /** The way each bus line runs on the copy's roads, for its length (M6-06). */
  lineRoutes: LineRoutes;
  /** Who rides the bus lines and uses the stops, as the last landing left it (M6-17). */
  transitUse: TransitUse;
  /** The interchange tool's input handling (M5.6-13). Its state is in the UI store too. */
  interchangeTool: InterchangeToolController;
  /** The roundabout tool's input handling (M5.6-16). Its state is in the UI store too. */
  roundaboutTool: RoundaboutToolController;
  /** The road signs tool's input handling (M5.7-20). Its state is in the UI store too. */
  junctionTool: JunctionToolController;
  /** The Plan switch and the plan the road tools draft into (M5-04). Its state is in the UI store too. */
  planMode: PlanDrafter;
  /** The debug panel's route tool. Its state is in the UI store too. */
  routeTool: RouteToolController;
  /** The debug panel's block overlay. Its state is in the UI store too. */
  blockOverlay: BlockOverlayController;
  /** The player chose a graphics preset. Kept in this browser; the renderer switches once its shaders are ready. */
  setPreset(preset: Preset): void;
  /** The player changed a sound setting. Kept in this browser, and heard at once. */
  setSound(patch: Partial<SoundSettings>): void;
  /** Moves the camera over building `id`'s lot, from the car panel's origin and destination. Nothing if the building is gone. */
  showBuilding(id: number): void;
  /** Moves the camera over (x, z), near enough to see `extent` metres across: the bottleneck list's entries (M5.7-03). */
  showPlace(x: number, z: number, extent: number): void;
  /** Turns the camera around the point it looks at until it faces north: a click on the compass. */
  faceNorth(): void;
}
