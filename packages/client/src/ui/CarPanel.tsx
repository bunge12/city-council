import { TRIP_HOME, TRIP_SHOPPING } from "@city-council/sim";
import { showCar, useCarPanel, type CarCard } from "./store";

// The car panel (M5-19, PRD "What the player sees" under M5): the pop a
// clicked car stands for, how many people it is, its home, its workplace or
// shop and where the car is going, with Follow to keep the camera on it.
// The figures come from the sim's `tripPops`; it sends nothing.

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

/** "1 person" or "80 people". */
export function peopleLabel(n: number): string {
  return n === 1 ? "1 person" : `${n.toLocaleString("en-US")} people`;
}

function Rows({ car }: { car: CarCard }) {
  return (
    <dl>
      <dt>Who</dt>
      <dd id="car-pop" data-pop={String(car.pop)}>
        Household {car.pop.toLocaleString("en-US")}, {peopleLabel(car.size)}
      </dd>
      <dt>Home</dt>
      <dd id="car-home" data-building={String(car.home)}>
        {car.homeName}
      </dd>
      <dt>{placeLabel(car.trip)}</dt>
      <dd id="car-place" data-building={String(car.place)}>
        {car.placeName}
      </dd>
      <dt>Going</dt>
      <dd id="car-going">{car.going}</dd>
    </dl>
  );
}

export function CarPanel() {
  const { car, following, arrived } = useCarPanel();
  if (!car) return null;
  return (
    <div className="panel car-panel" id="car-panel" role="dialog" aria-label="Car" data-car={String(car.id)} data-following={String(following)} data-arrived={String(arrived)}>
      <div className="stats-title">
        <h2>Car</h2>
        <button type="button" className="stats-close" aria-label="Close the car panel" onClick={() => showCar(null)}>
          ×
        </button>
      </div>
      <Rows car={car} />
      <div className="actions">
        {arrived ? (
          <span className="hint" id="car-arrived">
            Arrived
          </span>
        ) : (
          <button type="button" id="car-follow" aria-pressed={following} onClick={() => useCarPanel.setState({ following: !following })}>
            {following ? "Stop following" : "Follow"}
          </button>
        )}
      </div>
    </div>
  );
}
