// The loading screen's DOM (issue #327). It is written in index.html, so it
// is up from the page's first paint, before any script has run; this moves
// it on and takes it down. Plain elements, not React: the page shows a stage
// and then blocks its main thread on the next, so the stage must be in the
// document before the browser paints, which a React render scheduled for
// later would miss. Since M5.5-17 it is drawn in the interface's style
// (ui.css, #669): a panel card on dark slate, the game's name over the
// title, and the stage with its percentage under the bar.

import { LoadingProgress, type LoadStage, type LoadStageTime } from "./loading";

export interface LoadingScreen {
  /** True while the screen is up. */
  readonly visible: boolean;
  /** Moves the screen on to `stage` while it is up. Never moves back. */
  advance(stage: LoadStage): void;
  /** Takes the screen down for good. */
  done(): void;
  /** When each stage began and when the screen came down, by `performance.now()`, for tests. */
  report(): { stages: LoadStageTime[]; doneAt: number | null };
}

/**
 * The loading screen index.html put up as `root`, at its first stage.
 * `onDone` is called once, when it comes down, for whatever reason. Until
 * then the interface `behind` it takes no focus, and no key reaches the
 * game's shortcuts.
 */
export function createLoadingScreen(root: HTMLElement, behind: HTMLElement, onDone: () => void, now: () => number = () => performance.now()): LoadingScreen {
  const progress = new LoadingProgress(now);
  const fill = root.querySelector<HTMLElement>(".loading-fill");
  const track = root.querySelector<HTMLElement>(".loading-track");
  const step = root.querySelector<HTMLElement>(".loading-step");
  const percentText = root.querySelector<HTMLElement>(".loading-percent");

  const holdKey = (event: Event): void => event.stopPropagation();
  window.addEventListener("keydown", holdKey, { capture: true });
  behind.inert = true;

  const render = (): void => {
    const shown = progress.shown;
    if (!shown) return;
    const percent = Math.round(shown.progress * 100);
    if (fill) fill.style.transform = `scaleX(${shown.progress})`;
    track?.setAttribute("aria-valuenow", String(percent));
    track?.setAttribute("aria-valuetext", shown.label);
    if (step) step.textContent = `${shown.label}…`;
    if (percentText) percentText.textContent = `${percent}%`;
    document.body.dataset["loadingStage"] = shown.stage;
    const seen = document.body.dataset["loadingStages"];
    document.body.dataset["loadingStages"] = seen ? `${seen},${shown.stage}` : shown.stage;
  };

  progress.show("start");
  render();

  return {
    get visible() {
      return progress.visible;
    },
    advance(stage) {
      if (progress.advance(stage)) render();
    },
    done() {
      if (!progress.done()) return;
      root.remove();
      behind.inert = false;
      window.removeEventListener("keydown", holdKey, { capture: true });
      document.body.dataset["loadingStage"] = "";
      onDone();
    },
    report: () => ({ stages: [...progress.times], doneAt: progress.doneAt }),
  };
}
