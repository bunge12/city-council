// Sounds made in code a little each frame (#620). A loop takes tens of
// milliseconds to make, so its maker is a generator that yields between small
// slices of work, and the ambience runs it a couple of milliseconds a frame.

/** Runs `work` to its end at once. */
export function drain<R>(work: Generator<void, R>): R {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** Loops made once a page, a slice at a time. They come out the same however the work is split. */
export class LoopMaker<T extends object> {
  private making: Generator<void, T> | null = null;
  private made: T | null = null;

  constructor(private readonly work: () => Generator<void, T>) {}

  /**
   * Makes up to `slices` more slices, stopping once `ms` milliseconds have
   * gone, or once another as long as the longest so far would run past them,
   * so a frame keeps to `ms` unless one slice alone is longer. Returns the loops once they are made, else null.
   */
  make(slices: number = 1, ms: number = Infinity): T | null {
    if (this.made) return this.made;
    this.making ??= this.work();
    // The clock only decides how much is made this frame, never what: the loops come out the same however it is split.
    const timed = Number.isFinite(ms);
    const from = timed ? performance.now() : 0;
    let before = from;
    let longest = 0;
    for (let i = 0; i < slices; i++) {
      if (timed && i > 0) {
        const now = performance.now();
        longest = Math.max(longest, now - before);
        before = now;
        if (now - from + longest >= ms) return null;
      }
      let step: IteratorResult<void, T>;
      try {
        step = this.making.next();
      } catch (error) {
        // A generator that threw is finished: start again from nothing next time.
        this.making = null;
        throw error;
      }
      if (step.done) {
        this.made = step.value;
        this.making = null;
        return this.made;
      }
    }
    return null;
  }

  /** Makes what is left now. */
  now(): T {
    const loops = this.make(Infinity);
    if (!loops) throw new Error("the loops were not made");
    return loops;
  }

  /** Forgets what was made and half made, so a test can watch it made from the start. */
  forget(): void {
    this.made = null;
    this.making = null;
  }
}
