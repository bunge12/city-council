import { it } from "vitest";
import { createState } from "../src/index";
import { checkSaveMemory } from "./save-memory";

it("bounds the empty city's save buffers across three saves", () => {
  checkSaveMemory(createState(1), 0);
});
