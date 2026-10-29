import { describe, expect, it } from "vitest";
import { defaultTeacherPresentationView } from "./presentation";

describe("teacher default view", () => {
  it("opens the new evaluation contract in its teacher overview and preserves legacy stages", () => {
    expect(defaultTeacherPresentationView({ key: "reflection" }, 2)).toBe("evaluation");
    expect(defaultTeacherPresentationView({ key: "reflection" }, 1)).toBe("teaching");
    expect(defaultTeacherPresentationView({ key: "reflection" })).toBe("teaching");
    expect(defaultTeacherPresentationView({ key: "ai-learning" }, 2)).toBe("analytics");
  });
});
