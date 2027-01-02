import { describe, expect, it } from "vitest";
import { createMotionClock } from "../src/render/motion-clock";
import { TEST_SWITCH_KEY, readTestSwitch } from "../src/test-switch";

const storage = (value: string | null): Pick<Storage, "getItem"> => ({ getItem: (key) => (key === TEST_SWITCH_KEY ? value : null) });

describe("the motion clock (M5.5-01)", () => {
  it("runs on the frames' real seconds for a player", () => {
    const clock = createMotionClock({ frozenAt: null, cheapFrames: false });
    expect(clock.frozen()).toBe(false);
    expect(clock.frame(0.25, true)).toBe(0.25);
    expect(clock.frame(0.5, true)).toBe(0.5);
    expect(clock.now()).toBe(0.75);
    // A frame of no time, or a clock gone backwards, moves nothing.
    expect(clock.frame(0, true)).toBe(0);
    expect(clock.frame(-1, true)).toBe(0);
    expect(clock.frame(NaN, true)).toBe(0);
    expect(clock.now()).toBe(0.75);
  });

  it("stands at frozenClock's seconds, whatever frames pass", () => {
    const clock = createMotionClock({ frozenAt: 12, cheapFrames: false });
    expect(clock.frozen()).toBe(true);
    for (let k = 0; k < 100; k++) expect(clock.frame(1 / 60, true)).toBe(0);
    expect(clock.now()).toBe(12);
  });

  it("always stands under cheap frames, and freeing it does not start it", () => {
    const clock = createMotionClock({ frozenAt: null, cheapFrames: true });
    expect(clock.frozen()).toBe(true);
    expect(clock.frame(1, true)).toBe(0);
    clock.free();
    expect(clock.frozen()).toBe(true);
    expect(clock.frame(1, true)).toBe(0);
    expect(clock.now()).toBe(0);
  });

  it("is frozen and freed by the test hook while the page runs", () => {
    const clock = createMotionClock({ frozenAt: null, cheapFrames: false });
    clock.frame(2, true);
    clock.freeze();
    expect(clock.frame(1, true)).toBe(0);
    expect(clock.now()).toBe(2);
    clock.freeze(30);
    expect(clock.now()).toBe(30);
    clock.free();
    expect(clock.frame(1, true)).toBe(1);
    expect(clock.now()).toBe(31);
  });

  it("sways the trees only while the game runs, going on from where they stood", () => {
    const clock = createMotionClock({ frozenAt: null, cheapFrames: false });
    clock.frame(2, true);
    expect(clock.sway()).toBe(2);
    // Paused: the clock goes on for the clouds and the water, and the trees hold their bend.
    expect(clock.frame(3, false)).toBe(3);
    expect(clock.now()).toBe(5);
    expect(clock.sway()).toBe(2);
    clock.frame(0.5, true);
    expect(clock.sway()).toBe(2.5);
    // A test that sets the clock or steps it by hand moves the trees too, paused or not.
    clock.freeze(20);
    expect(clock.sway()).toBe(20);
    clock.step(1);
    expect(clock.sway()).toBe(21);
  });

  it("is stepped by hand while it stands, in the amounts asked", () => {
    for (const cheapFrames of [false, true]) {
      const clock = createMotionClock({ frozenAt: 5, cheapFrames });
      expect(clock.step(0.5)).toBe(0.5);
      expect(clock.step(0)).toBe(0);
      expect(clock.now()).toBe(5.5);
      expect(clock.frozen()).toBe(true);
    }
  });
});

describe("frozenClock in the test switch", () => {
  it("reads seconds of zero or more, and a running clock for anything else", () => {
    expect(readTestSwitch(storage(JSON.stringify({ frozenClock: 0 }))).frozenClock).toBe(0);
    expect(readTestSwitch(storage(JSON.stringify({ frozenClock: 7.5 }))).frozenClock).toBe(7.5);
    for (const bad of [-1, "3", true, null]) expect(readTestSwitch(storage(JSON.stringify({ frozenClock: bad }))).frozenClock, String(bad)).toBeNull();
    expect(readTestSwitch(storage(null)).frozenClock).toBeNull();
  });

  it("is apart from cheap frames", () => {
    expect(readTestSwitch(storage(JSON.stringify({ frozenClock: 0, cheapFrames: false })))).toMatchObject({ frozenClock: 0, cheapFrames: false });
    expect(readTestSwitch(storage(JSON.stringify({ cheapFrames: true })))).toMatchObject({ frozenClock: null, cheapFrames: true });
  });
});
