import { useServices } from "./hooks";
import { useCameraYaw } from "./store";
import { useTip } from "./Tip";
import { compassTo } from "./traffic-trips";

/** The compass point a camera on bearing `yaw` looks toward: 0 stands south of its target, looking north (camera/rig.ts). */
export function facing(yaw: number): string {
  return compassTo(0, 0, -Math.sin(yaw), -Math.cos(yaw));
}

/**
 * The compass over the time card: its needle and N point to north on the
 * map as the camera turns. A click turns the camera to face north.
 */
export function Compass() {
  const { faceNorth } = useServices();
  const yaw = useCameraYaw((s) => s.yaw);
  const { props, tip } = useTip(`Facing ${facing(yaw)}. Click to face north.`);
  // The camera's bearing runs the same way round as an SVG turn: from the east, looking west, north is to the right.
  const turn = (yaw * 180) / Math.PI;
  return (
    <button type="button" className="compass" id="compass" aria-label="Compass" onClick={faceNorth} {...props}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <g id="compass-needle" transform={`rotate(${turn.toFixed(1)} 22 22)`}>
          <path className="ticks" d="M22 38.5v3M2.5 22h3M38.5 22h3" />
          <path className="north" d="M22 13 27 23h-10z" />
          <path className="south" d="M22 33 27 23h-10z" />
          {/* The letter goes round with the needle and stays upright. */}
          <text x="22" y="7.5" transform={`rotate(${(-turn).toFixed(1)} 22 7.5)`}>
            N
          </text>
        </g>
      </svg>
      {tip}
    </button>
  );
}
