// The ways a trip can be made (M6-07), apart from the split in modes.ts so
// that traffic.ts can size its figures by mode without importing the split
// and what it reads.

/** The ways a trip can be made. A mode's place here is its id. */
export const MODES = ["driving", "bus", "cycling", "walking"] as const;
export type Mode = (typeof MODES)[number];
export const MODE_DRIVING = 0;
export const MODE_BUS = 1;
export const MODE_CYCLING = 2;
export const MODE_WALKING = 3;
