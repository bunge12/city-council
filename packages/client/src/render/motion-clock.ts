// The one clock for everything on screen that moves on its own (M5.5-01,
// #654): the cars today, and water, clouds, smoke and swaying trees from
// later look issues. It runs in real seconds from the page's frames, never
// in game time, and is never in sim state: two players' screens need not
// agree on it (CLAUDE.md rule 8).
//
// A test can stand it still. The test switch's `frozenClock` stands it at a
// fixed time from the page's start, and the test hook freezes or frees it
// while the page runs, so the look lab and the walkthroughs can compare two
// pictures and still see things move. Under the test switch's cheap frames
// (#226) it always stands still: a frame is drawn only when something
// changed, and a ticking uniform would change every frame. A test still
// moves it on by hand with `step`, in fixed amounts, whatever the runner's
// speed.
//
// The trees' sway has its own seconds, `sway`, which frames leave standing
// while the game is paused, so the trees hold the bend they paused in and go
// on from it. A test moves both by hand, paused or not.

export interface MotionClock {
  /** Real seconds on the clock. */
  now(): number;
  /** Real seconds the trees have swayed: as `now`, less the frames that passed while the game was paused. */
  sway(): number;
  /** Whether frames leave it standing. */
  frozen(): boolean;
  /**
   * Moves the clock on by one frame of `seconds`, unless it stands still,
   * and returns the seconds it moved: what each moving thing moves by this
   * frame. The trees' sway moves with it only while the game is `running`.
   */
  frame(seconds: number, running: boolean): number;
  /** Moves the clock on by `seconds` even while it stands, for a test that drives it by hand. Returns `seconds`. */
  step(seconds: number): number;
  /** Stands the clock still, at `at` seconds if given or where it is. */
  freeze(at?: number): void;
  /** Lets frames move the clock again. Under cheap frames it stays frozen. */
  free(): void;
}

export interface MotionClockOptions {
  /** The test switch's `frozenClock`: the seconds the clock stands at from the start, or null to run. */
  frozenAt: number | null;
  /** The test switch's cheap frames, under which the clock always stands. */
  cheapFrames: boolean;
}

/** A clock as the test switch sets it. A player's runs from 0. */
export function createMotionClock(options: MotionClockOptions): MotionClock {
  let seconds = options.frozenAt ?? 0;
  let swaySeconds = seconds;
  let frozen = options.cheapFrames || options.frozenAt !== null;
  return {
    now: () => seconds,
    sway: () => swaySeconds,
    frozen: () => frozen,
    frame(elapsed, running) {
      if (frozen || !(elapsed > 0)) return 0;
      seconds += elapsed;
      if (running) swaySeconds += elapsed;
      return elapsed;
    },
    step(elapsed) {
      if (!(elapsed > 0)) return 0;
      seconds += elapsed;
      swaySeconds += elapsed;
      return elapsed;
    },
    freeze(at) {
      frozen = true;
      if (at !== undefined && Number.isFinite(at)) {
        seconds = at;
        swaySeconds = at;
      }
    },
    free() {
      if (!options.cheapFrames) frozen = false;
    },
  };
}
