import { describe, expect, it } from "vitest";
import { dispatchPlaybackModalBlock, readPlaybackModalBlock } from "./activity-events";

describe("late player display blocking", () => {
  it("retains a display block for a player mounted after teacher stage navigation", () => {
    dispatchPlaybackModalBlock({ source: "learning-display", blocked: true, restorePlayback: false });
    expect(readPlaybackModalBlock("learning-display")).toEqual({ source: "learning-display", blocked: true, restorePlayback: false });
    dispatchPlaybackModalBlock({ source: "lecture-chat", blocked: true });
    dispatchPlaybackModalBlock({ source: "lecture-chat", blocked: false });
    expect(readPlaybackModalBlock("learning-display")?.blocked).toBe(true);
    dispatchPlaybackModalBlock({ source: "learning-display", blocked: false, restorePlayback: false });
    expect(readPlaybackModalBlock("learning-display")).toBeUndefined();
  });
});
