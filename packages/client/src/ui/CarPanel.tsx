import { TRIP_HOME, TRIP_SHOPPING } from "@city-council/sim";
import type { MouseEvent } from "react";
import { useServices } from "./hooks";
import { showCar, useCarPanel, type CarCard, type CarProgress } from "./store";

// The car panel (M5-19, PRD "What the player sees" under M5): who is in a
// clicked car (M5-28: a house's household, or one of a denser home's block
// of residents), where it is going, and the
// trip's origin and destination (its home and its workplace or shop, in the
// order it drives between them), each a button that takes the camera there.
// A bar shows how far along its route the car is: it appears where its
// route enters the view, not at its origin. Follow keeps the camera on the
// car while the player turns, tilts and zooms; a pan lets it go. Escape
// closes the panel. The figures come from the sim's `tripPops`; it sends
// nothing.
//
// While the panel is open the map shows the car's route still to drive, a
// pin over the car and a pin over each end of its trip, green at the origin
// and red at the destination, as the dots by their names here (#619, drawn
// by main.ts). A button clicked with the mouse lets go of focus, so Space
// still pauses and resumes the game rather than pressing it again.

/** A click from the mouse leaves no focus on its button, so Space goes to the game (#619). A key press keeps focus there. */
export function releaseFocus(e: MouseEvent<HTMLElement>): void {
  if (e.detail > 0) e.currentTarget.blur();
}

/** What the place line is called for a trip: a shopper's shop, otherwise the workplace. */
export function placeLabel(trip: number): string {
  return trip === TRIP_SHOPPING ? "Shop" : "Workplace";
}

/** What a car that stands for no pop is doing, in words (#946). */
export const QUEUED_LABEL = "Queued in traffic";

/**
 * Who is in a car that stands for no pop (#946). Every other car on screen
 * stands for a real pop; on a road far over capacity the trips the client
 * was given are too few to draw the queue, and the rest of it are these.
 */
export const NO_POP_LABEL = "No one in particular: drawn to fill the queue on this road";

/** Where a car on `trip` is going, in words. */
export function goingLabel(trip: number): string {
  if (trip === TRIP_HOME) return "Driving home from work";
  if (trip === TRIP_SHOPPING) return "Driving to the shops";
  return "Driving to work";
}

/** One end of a trip: the building, its name, and whether it is the home or the workplace or shop. */
export interface TripEnd {
  building: number;
  name: string;
  role: "home" | "place";
  label: string;
}

/** Where `car`'s trip starts and ends: home to the workplace or shop, or the workplace to home on the way back. */
export function tripEnds(car: CarCard): { origin: TripEnd; destination: TripEnd } {
  const home: TripEnd = { building: car.home, name: car.homeName, role: "home", label: "Home" };
  const place: TripEnd = { building: car.place, name: car.placeName, role: "place", label: placeLabel(car.trip) };
  return car.trip === TRIP_HOME ? { origin: place, destination: home } : { origin: home, destination: place };
}

/** Whole per cent of the route driven, 0 to 100. */
export function progressPercent(p: CarProgress): number {
  return p.length > 0 ? Math.min(100, Math.max(0, Math.floor((100 * p.done) / p.length))) : 100;
}

/** "62% of the way, 1.4 km to go", "Arrived" once there, or "Gone" when the car is no more (a new city). */
export function progressLabel(p: CarProgress | null, arrived: boolean): string {
  if (arrived) return "Arrived";
  if (!p) return "Gone";
  const left = Math.max(0, p.length - p.done);
  const to = left >= 1000 ? `${(left / 1000).toFixed(1)} km` : `${Math.round(left / 10) * 10} m`;
  return `${progressPercent(p)}% of the way, ${to} to go`;
}

/**
 * Who is in the car (M5-28). A pop in a density 1 home is one household:
 * "Household of 3". A pop in a denser home is a block of residents who
 * share a workplace and drive many cars, so the car is one of them:
 * "Commuter, one of 76 residents of this block", or "Shopper" on a shopping
 * trip. A home that is gone, density null, reads as a block, since only a
 * house's pop is one household. The pop's number is not shown.
 */
export function whoLabel(car: Pick<CarCard, "size" | "trip" | "homeDensity">): string {
  if (car.homeDensity === 1) return `Household of ${car.size.toLocaleString("en-US")}`;
  const who = car.trip === TRIP_SHOPPING ? "Shopper" : "Commuter";
  return car.size === 1 ? `${who}, the only resident of this block` : `${who}, one of ${car.size.toLocaleString("en-US")} residents of this block`;
}

function End({ id, end }: { id: string; end: TripEnd }) {
  const { showBuilding } = useServices();
  return (
    <dd>
      <button
        type="button"
        className="car-place"
        id={id}
        data-building={String(end.building)}
        data-role={end.role}
        title={`Go to ${end.name}`}
        onClick={(e) => {
          releaseFocus(e);
          showBuilding(end.building);
        }}
      >
        <span className={`car-place-dot ${id}-dot`} aria-hidden="true" />
        <span className="car-place-name">{end.name}</span>
        <span className="car-place-kind">{end.label}</span>
      </button>
    </dd>
  );
}

function Progress({ progress, arrived }: { progress: CarProgress | null; arrived: boolean }) {
  const percent = arrived ? 100 : progress ? progressPercent(progress) : null;
  return (
    <dd id="car-progress" data-percent={percent === null ? "" : String(percent)}>
      <div className="car-progress-bar" role="progressbar" aria-label="Progress to the destination" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
        <div style={{ width: `${percent ?? 0}%` }} />
      </div>
      <span className="car-progress-text">{progressLabel(progress, arrived)}</span>
    </dd>
  );
}

function Rows({ car, progress, arrived }: { car: CarCard; progress: CarProgress | null; arrived: boolean }) {
  if (car.noPop) {
    return (
      <dl>
        <dt>Who</dt>
        <dd id="car-pop" data-pop={String(car.pop)} data-no-pop="true">
          {NO_POP_LABEL}
        </dd>
        <dt>Going</dt>
        <dd id="car-going">{car.going}</dd>
      </dl>
    );
  }
  const { origin, destination } = tripEnds(car);
  return (
    <dl>
      <dt>Who</dt>
      <dd id="car-pop" data-pop={String(car.pop)} data-home-density={car.homeDensity === null ? "" : String(car.homeDensity)}>
        {whoLabel(car)}
      </dd>
      <dt>Going</dt>
      <dd id="car-going">{car.going}</dd>
      <dt>Origin</dt>
      <End id="car-origin" end={origin} />
      <dt>Destination</dt>
      <End id="car-destination" end={destination} />
      <dt>Progress</dt>
      <Progress progress={progress} arrived={arrived} />
    </dl>
  );
}

export function CarPanel() {
  const { car, following, arrived, progress } = useCarPanel();
  if (!car) return null;
  return (
    <div className="panel car-panel" id="car-panel" role="dialog" aria-label="Car" data-car={String(car.id)} data-following={String(following)} data-arrived={String(arrived)}>
      <div className="stats-title">
        <h2>Car</h2>
        <button type="button" className="stats-close" aria-label="Close the car panel" onClick={() => showCar(null)}>
          ×
        </button>
      </div>
      <Rows car={car} progress={progress} arrived={arrived} />
      {/* Once it has arrived the progress row says so, and there is nothing left to follow. */}
      {arrived || car.noPop ? null : (
        <div className="actions">
          <button type="button" id="car-follow" aria-pressed={following}
            onClick={(e) => {
              releaseFocus(e);
              useCarPanel.setState({ following: !following });
            }}
          >
            {following ? "Stop following" : "Follow"}
          </button>
        </div>
      )}
    </div>
  );
}
