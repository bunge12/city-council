import { LOAD_MATERIALS, TRIP_HOME, TRIP_SHOPPING } from "@city-council/sim";
import type { MouseEvent } from "react";
import { useServices } from "./hooks";
import { lineCss } from "./line-rows";
import { showCar, useCarPanel, type CarCard, type CarProgress, type FreightEnd, type RiderCard, type WalkPart } from "./store";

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
//
// A truck (M5.7-15) gets the same panel titled Truck: what it carries, raw
// materials or goods, and where from and where to, an outside connection
// named as the map edge it is on. It stands for no pop, so it has no Who
// row and no home. Follow works as for a car.
//
// Someone on foot (M6-15) gets it too, titled Pedestrian, with a row for how
// long the walk takes. For a trip by bus (M6-18) it says which leg they are
// on and the line they walk to, wait for or ride, and its progress is the
// leg's. Follow stays with them onto the bus and off it.

/** A click from the mouse leaves no focus on its button, so Space goes to the game (#619). A key press keeps focus there. */
export function releaseFocus(e: MouseEvent<HTMLElement>): void {
  if (e.detail > 0) e.currentTarget.blur();
}

/** What the place line is called for a trip: a shopper's shop, otherwise the workplace. */
export function placeLabel(trip: number): string {
  return trip === TRIP_SHOPPING ? "Shop" : "Workplace";
}

/** Where a car on `trip` is going, in words. */
export function goingLabel(trip: number): string {
  if (trip === TRIP_HOME) return "Driving home from work";
  if (trip === TRIP_SHOPPING) return "Driving to the shops";
  return "Driving to work";
}

/** Where someone on foot is going (M6-15): their whole trip on foot, or the walk to the bus stop or from it. */
export function walkGoingLabel(trip: number, part: WalkPart): string {
  const where = trip === TRIP_HOME ? "home from work" : trip === TRIP_SHOPPING ? "to the shops" : "to work";
  if (part === "toStop") return `Walking to the bus stop, on the way ${where}`;
  if (part === "fromStop") return `Walking from the bus stop, on the way ${where}`;
  return `Walking ${where}`;
}

/** What a bus rider is doing (M6-18), by the line's name, or as `walkGoingLabel` on the walk from the last stop. */
export function riderGoingLabel(trip: number, rider: RiderCard): string {
  if (!rider.line) return walkGoingLabel(trip, "fromStop");
  const where = trip === TRIP_HOME ? "home from work" : trip === TRIP_SHOPPING ? "to the shops" : "to work";
  const doing = rider.stage === "wait" ? "Waiting for" : rider.stage === "ride" ? "Riding" : "Walking to the stop for";
  return `${doing} ${rider.line.name}, on the way ${where}`;
}

/** How long a walk takes: "About 7 minutes", or under one. */
export function walkTimeLabel(minutes: number): string {
  const whole = Math.round(minutes);
  return whole < 1 ? "Under a minute" : `About ${whole} ${whole === 1 ? "minute" : "minutes"}`;
}

/** One end of a trip: the building, its name, and whether it is the home or the workplace or shop, or a truck's end; a truck's end with no building is the point `at`. */
export interface TripEnd {
  building: number;
  name: string;
  role: "home" | "place" | "from" | "to";
  label: string;
  at?: { x: number; z: number } | null;
}

/** A truck's load in words (M5.7-15): the sim's `LOAD_MATERIALS` or `LOAD_GOODS`. */
export function loadLabel(load: number): string {
  return load === LOAD_MATERIALS ? "Raw materials" : "Goods";
}

/** Where a truck is going (M5.7-15): in from a map edge, out to one, or across the city. */
export function truckGoingLabel(load: number, fromEdge: boolean, toEdge: boolean): string {
  const what = load === LOAD_MATERIALS ? "raw materials" : "goods";
  if (fromEdge) return `Bringing ${what} into the city`;
  if (toEdge) return `Taking ${what} out of the city`;
  return `Delivering ${what}`;
}

/** The map edge nearest (x, z) on a map `size` metres a side, as the truck card names an outside connection: "North map edge". North is toward z 0. */
export function mapEdgeName(x: number, z: number, size: number): string {
  const edges: [number, string][] = [
    [z, "North"],
    [size - x, "East"],
    [size - z, "South"],
    [x, "West"],
  ];
  edges.sort((a, b) => a[0] - b[0]);
  return `${edges[0]?.[1] ?? "North"} map edge`;
}

/** Where `car`'s trip starts and ends: home to the workplace or shop, or the workplace to home on the way back; a truck's from where it leaves to where it goes. */
export function tripEnds(car: CarCard): { origin: TripEnd; destination: TripEnd } {
  if (car.freight) {
    const end = (e: FreightEnd, role: "from" | "to"): TripEnd => ({ building: e.building, name: e.name, role, label: role === "from" ? "From" : "To", at: e.at });
    return { origin: end(car.freight.from, "from"), destination: end(car.freight.to, "to") };
  }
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
  if (p.rider === "wait") return "Waiting at the stop";
  if (p.rider === "ride") return left <= 1 ? "Gets off at the next stop" : `Gets off in ${Math.ceil(left)} stops`;
  const to = left >= 1000 ? `${(left / 1000).toFixed(1)} km` : `${Math.round(left / 10) * 10} m`;
  return `${progressPercent(p)}% of the way${p.rider === "toStop" ? " to the stop" : ""}, ${to} to go`;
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
  const { showBuilding, showPlace } = useServices();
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
          // A truck's end at a map edge has no building: the camera goes to its point.
          if (end.building < 0 && end.at) showPlace(end.at.x, end.at.z, 300);
          else showBuilding(end.building);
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
  const { origin, destination } = tripEnds(car);
  return (
    <dl>
      {car.freight ? (
        <>
          <dt>Carries</dt>
          <dd id="car-load">{car.freight.load}</dd>
        </>
      ) : (
        <>
          <dt>Who</dt>
          <dd id="car-pop" data-pop={String(car.pop)} data-home-density={car.homeDensity === null ? "" : String(car.homeDensity)}>
            {whoLabel(car)}
          </dd>
        </>
      )}
      <dt>Going</dt>
      <dd id="car-going">{car.going}</dd>
      {car.rider ? (
        <>
          <dt>Leg</dt>
          <dd id="car-leg" data-stage={car.rider.stage}>{`${car.rider.leg} of ${car.rider.legs}`}</dd>
          {car.rider.line ? (
            <>
              <dt>Line</dt>
              <dd id="car-line">
                <span className="line-swatch" style={{ background: lineCss(car.rider.line.colour) }} aria-hidden="true" />
                {car.rider.line.name}
              </dd>
            </>
          ) : null}
        </>
      ) : null}
      {car.walk && (!car.rider || car.rider.stage === "walk") ? (
        <>
          <dt>Walk</dt>
          <dd id="car-walk">{walkTimeLabel(car.walk.minutes)}</dd>
        </>
      ) : null}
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
  const title = car.freight ? "Truck" : car.walk ? "Pedestrian" : "Car";
  return (
    <div className="panel car-panel" id="car-panel" role="dialog" aria-label={title} data-car={String(car.id)} data-truck={String(car.freight !== null)} data-walker={String(car.walk !== undefined)} data-following={String(following)} data-arrived={String(arrived)}>
      <div className="stats-title">
        <h2>{title}</h2>
        <button type="button" className="stats-close" aria-label={`Close the ${title.toLowerCase()} panel`} onClick={() => showCar(null)}>
          ×
        </button>
      </div>
      <Rows car={car} progress={progress} arrived={arrived} />
      {/* Once it has arrived the progress row says so, and there is nothing left to follow. */}
      {arrived ? null : (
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
