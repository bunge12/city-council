// Settings for the UI shell. Host and display numbers, not game balance.

/** Worker time one tick may take, in ms. The debug panel measures against it. See M0.md. */
export const TICK_BUDGET_MS = 20;

/**
 * Game days the milestone notice stays up before it goes by itself (M4-14).
 * Game time, read from the copy's tick, so a paused city keeps it until it
 * is closed and a slow machine shows it as long as a fast one.
 */
export const MILESTONE_NOTICE_DAYS = 3;

/**
 * Real milliseconds a note about city files, such as "Downloaded ... at tick
 * ...", stays up before it goes by itself. Counted from when the page is
 * ready and its graphics preset has landed, so a note set before a reload
 * is not spent behind the loading screen or a shader compile.
 */
export const FILE_NOTE_MS = 8_000;
