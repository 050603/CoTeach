import { describe, expect, it } from "vitest";
import { getLearningDisplayIssue, type LearningDisplaySnapshot } from "./learning-display-policy";

const desktop: LearningDisplaySnapshot = {
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36",
  userAgentDataMobile: false, platform: "Win32", maxTouchPoints: 0, pointerCoarse: false,
  screenWidth: 1920, screenHeight: 1080, innerWidth: 1440, innerHeight: 813,
  outerWidth: 1440, outerHeight: 900, visualViewportScale: 1, devicePixelRatio: 1,
};

function pageZoom(factor: number, changes: Partial<LearningDisplaySnapshot> = {}): LearningDisplaySnapshot {
  return { ...desktop, innerWidth: Math.round(1440 / factor), innerHeight: Math.round(813 / factor),
    devicePixelRatio: factor, ...changes };
}

describe("learning display device policy", () => {
  it.each([
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1", screenWidth: 390, screenHeight: 844 },
    { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/144.0 Mobile Safari/537.36", userAgentDataMobile: true, screenWidth: 412, screenHeight: 915 },
    { userAgent: "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) Mobile/15E148", screenWidth: 320, screenHeight: 568 },
    { userAgent: "Reduced UA", userAgentDataMobile: true, screenWidth: 393, screenHeight: 852 },
  ])("blocks an identified phone independent of its viewport: $userAgent", device => {
    expect(getLearningDisplayIssue({ ...desktop, ...device, innerWidth: 1280, innerHeight: 720 })).toEqual({ kind: "phone" });
  });

  it("recognizes a desktop-site phone from its small screen and touch capability", () => {
    expect(getLearningDisplayIssue({ ...desktop, userAgentDataMobile: undefined,
      maxTouchPoints: 5, pointerCoarse: true, screenWidth: 393, screenHeight: 852 })).toEqual({ kind: "phone" });
  });

  it.each([
    { userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1", screenWidth: 768, screenHeight: 1024, maxTouchPoints: 5 },
    { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", platform: "MacIntel", screenWidth: 1024, screenHeight: 1366, maxTouchPoints: 5 },
    { userAgent: "Mozilla/5.0 (Linux; Android 15; SM-X900) AppleWebKit/537.36 Chrome/144.0 Safari/537.36", screenWidth: 800, screenHeight: 1280, maxTouchPoints: 10 },
    { userAgent: "Mozilla/5.0 (Linux; Android 15; Tablet) Chrome/144.0 Mobile Safari/537.36", userAgentDataMobile: true, screenWidth: 600, screenHeight: 960, maxTouchPoints: 5 },
  ])("keeps a tablet usable in split view and during pinch zoom: $userAgent", device => {
    expect(getLearningDisplayIssue({ ...desktop, ...device, innerWidth: 320, innerHeight: 650, visualViewportScale: 1.5 })).toBeNull();
  });

  it("does not classify a narrow desktop window or a touch laptop as a phone", () => {
    expect(getLearningDisplayIssue({ ...desktop, innerWidth: 390, innerHeight: 553, outerWidth: 406, outerHeight: 640 })).toBeNull();
    expect(getLearningDisplayIssue({ ...desktop, maxTouchPoints: 10, pointerCoarse: true })).toBeNull();
  });

  it("does not infer a device from missing UA or missing screen dimensions alone", () => {
    expect(getLearningDisplayIssue({ userAgent: "", innerWidth: 390, innerHeight: 640 })).toBeNull();
    expect(getLearningDisplayIssue({ ...desktop, userAgent: "Unknown", platform: undefined, userAgentDataMobile: undefined,
      screenWidth: undefined, screenHeight: undefined, maxTouchPoints: 5, pointerCoarse: true })).toBeNull();
  });
});

describe("learning display zoom policy", () => {
  it.each([1, 1.25, 1.5, 2, 2.5, 3])("allows 100%% page zoom at OS/Retina DPR %s", devicePixelRatio => {
    expect(getLearningDisplayIssue({ ...desktop, devicePixelRatio })).toBeNull();
  });

  it.each([0.5, 2 / 3, 0.75, 0.8, 0.9, 1.1, 1.2, 1.25, 4 / 3, 1.5, 1.75, 2, 2.5, 3, 4, 5])("detects initially zoomed desktop geometry at %s without a stored baseline", factor => {
    expect(getLearningDisplayIssue(pageZoom(factor))).toEqual({ kind: "zoom", percent: Math.round(factor * 100) });
  });

  it("handles normal window borders and fractional OS scaling independently of page zoom", () => {
    expect(getLearningDisplayIssue(pageZoom(1.25, { outerWidth: 1456, devicePixelRatio: 1.875 }))).toEqual({ kind: "zoom", percent: 125 });
    expect(getLearningDisplayIssue({ ...desktop, outerWidth: 1456, devicePixelRatio: 1.5 })).toBeNull();
  });

  it.each([
    { innerWidth: 1140, innerHeight: 813 }, // Ordinary browser sidebar / side-docked DevTools.
    { innerWidth: 1152, innerHeight: 813 }, // Width alone is exactly a fake 125%.
    { innerWidth: 1309, innerHeight: 813 }, // Width alone is exactly a fake 110%.
    { innerWidth: 1440, innerHeight: 480 }, // Bottom-docked DevTools.
    { innerWidth: 1152, innerHeight: 380 }, // Both axes lose much more than browser chrome.
  ])("does not treat obvious sidebar/DevTools geometry as zoom: %j", geometry => {
    expect(getLearningDisplayIssue({ ...desktop, ...geometry })).toBeNull();
  });

  it("returns unknown for an arbitrary width gap rather than rounding it to a zoom factor", () => {
    expect(getLearningDisplayIssue({ ...desktop, innerWidth: 1223, innerHeight: 695 })).toBeNull();
  });

  it("requires consistent axes even if DPR resembles a familiar page zoom", () => {
    expect(getLearningDisplayIssue(pageZoom(1.25, { innerHeight: 813 }))).toBeNull();
    expect(getLearningDisplayIssue(pageZoom(1.25, { outerHeight: 100 }))).toBeNull();
  });

  it("reads fullscreen and installed-app geometry using their different chrome bounds", () => {
    expect(getLearningDisplayIssue({ ...pageZoom(1.25), displayMode: "fullscreen", innerHeight: 720 })).toEqual({ kind: "zoom", percent: 125 });
    expect(getLearningDisplayIssue({ ...pageZoom(1.25), displayMode: "standalone", innerHeight: 696 })).toEqual({ kind: "zoom", percent: 125 });
    expect(getLearningDisplayIssue({ ...desktop, displayMode: "fullscreen", innerHeight: 900 })).toBeNull();
  });

  it("detects desktop pinch magnification without relying on DPR or window chrome", () => {
    expect(getLearningDisplayIssue({ ...desktop, visualViewportScale: 1.5, devicePixelRatio: 2 })).toEqual({ kind: "zoom", percent: 150 });
    expect(getLearningDisplayIssue({ ...desktop, visualViewportScale: 0.8 })).toEqual({ kind: "zoom", percent: 80 });
    expect(getLearningDisplayIssue({ ...desktop, visualViewportScale: 1.00001 })).toBeNull();
  });

  it("treats hidden-document/invalid pinch readings as unknown, not 0% or NaN zoom", () => {
    for (const visualViewportScale of [0, -1, NaN, Infinity]) {
      expect(getLearningDisplayIssue({ ...desktop, visualViewportScale })).toBeNull();
    }
  });

  it("leaves unsupported browser page zoom unclassified while still recognizing explicit pinch", () => {
    const safari = { ...pageZoom(1.25), userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", platform: "MacIntel" };
    expect(getLearningDisplayIssue(safari)).toBeNull();
    expect(getLearningDisplayIssue({ ...safari, visualViewportScale: 1.5 })).toEqual({ kind: "zoom", percent: 150 });
  });

  it("supports desktop Firefox geometry without treating its Retina display as zoom", () => {
    const firefox = { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0" };
    expect(getLearningDisplayIssue({ ...desktop, ...firefox, devicePixelRatio: 2 })).toBeNull();
    expect(getLearningDisplayIssue(pageZoom(1.5, firefox))).toEqual({ kind: "zoom", percent: 150 });
  });

  it("returns null for missing, zero and non-finite window dimensions", () => {
    for (const value of [undefined, 0, -1, NaN, Infinity]) {
      expect(getLearningDisplayIssue({ ...pageZoom(1.25), outerWidth: value })).toBeNull();
      expect(getLearningDisplayIssue({ ...pageZoom(1.25), innerHeight: value })).toBeNull();
    }
  });
});
