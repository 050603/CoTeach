import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchPlaybackModalBlock, readPlaybackModalBlock } from "@openmaic/lib/playback/activity-events";
import { RESOURCE_PLAYER_CHANNEL, resourceIdentity, type ResourcePlayerConfiguration } from "@/components/openmaic-bridge/resource-player-protocol";
import type { PlaybackSyncState } from "@openmaic/components/stage-experience";

vi.mock("@/components/openmaic-bridge/openmaic-resource-runtime", () => ({
  OpenMaicResourceRuntime: ({ onPlaybackStateChange }: { onPlaybackStateChange: (state: Omit<PlaybackSyncState, "version">) => void }) =>
    <button data-display-blocked={Boolean(readPlaybackModalBlock("learning-display")?.blocked)} onClick={() => onPlaybackStateChange({ engineMode: "paused", snapshot: { sceneId: "one", sceneIndex: 0, actionIndex: 1, consumedDiscussions: [] } })}>Resource runtime</button>,
}));
vi.mock("@/components/openmaic-bridge/student-stage-host", () => ({ StudentStageHost: () => <div>Teacher preview</div> }));
import ResourcePlayerFrame from "./page";

let parentFrame: HTMLIFrameElement;
beforeEach(() => {
  parentFrame = document.createElement("iframe");
  document.body.append(parentFrame);
  vi.spyOn(window, "parent", "get").mockReturnValue(parentFrame.contentWindow!);
});
afterEach(() => {
  dispatchPlaybackModalBlock({ source: "learning-display", blocked: false, restorePlayback: false });
  vi.restoreAllMocks();
  parentFrame.remove();
});

const config: ResourcePlayerConfiguration = { classroomId: "room", sceneId: "one", experience: "projected-readonly" };
function configure(configuration = config, overrides = {}, origin = window.location.origin, source: MessageEventSource | null = parentFrame.contentWindow) {
  fireEvent(window, new MessageEvent("message", { origin, source, data: {
    channel: RESOURCE_PLAYER_CHANNEL, type: "configure", identity: resourceIdentity(configuration), configuration, ...overrides,
  } }));
}

describe("resource frame display interruption", () => {
  it("keeps an already-open legacy v1 parent compatible while rejecting a supplied mismatched identity", () => {
    render(<ResourcePlayerFrame />);
    configure(config, { identity: null });
    expect(screen.queryByRole("button", { name: "Resource runtime" })).toBeNull();
    fireEvent(window, new MessageEvent("message", { origin: window.location.origin, source: parentFrame.contentWindow,
      data: { channel: RESOURCE_PLAYER_CHANNEL, type: "configure", configuration: config } }));
    expect(screen.getByRole("button", { name: "Resource runtime" })).toHaveAttribute("data-display-blocked", "false");
    expect(readPlaybackModalBlock("learning-display")).toBeUndefined();
  });

  it("accepts only its same-origin parent and matching configuration identity", () => {
    render(<ResourcePlayerFrame />);
    configure(config, {}, "https://unrelated.example");
    configure(config, {}, window.location.origin, window);
    configure(config, { identity: "wrong-resource" });
    configure({ ...config, learningDisplayBlocked: "true" } as unknown as ResourcePlayerConfiguration);
    expect(screen.queryByRole("button", { name: "Resource runtime" })).toBeNull();
    expect(readPlaybackModalBlock("learning-display")).toBeUndefined();
    configure({ ...config, learningDisplayBlocked: true });
    expect(screen.getByRole("button", { name: "Resource runtime" })).toHaveAttribute("data-display-blocked", "true");
  });

  it("publishes the first block before runtime mount, clears it on return, and never echoes readonly pause/resume to teacher controls", () => {
    const post = vi.spyOn(parentFrame.contentWindow!, "postMessage");
    const view = render(<ResourcePlayerFrame />);
    configure({ ...config, learningDisplayBlocked: true });
    expect(readPlaybackModalBlock("learning-display")).toEqual({ source: "learning-display", blocked: true, restorePlayback: false });
    fireEvent.click(screen.getByRole("button", { name: "Resource runtime" }));
    configure(config);
    expect(readPlaybackModalBlock("learning-display")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Resource runtime" }));
    expect(post.mock.calls.filter(([message]) => message.type === "playback")).toEqual([]);
    configure({ ...config, learningDisplayBlocked: true });
    view.unmount();
    expect(readPlaybackModalBlock("learning-display")).toBeUndefined();
  });

  it("retains teacher resource feedback while excluding display-driven pauses", () => {
    const post = vi.spyOn(parentFrame.contentWindow!, "postMessage");
    render(<ResourcePlayerFrame />);
    configure({ ...config, experience: "teacher-resource", learningDisplayBlocked: true });
    fireEvent.click(screen.getByRole("button", { name: "Resource runtime" }));
    expect(post.mock.calls.filter(([message]) => message.type === "playback")).toEqual([]);
    configure({ ...config, experience: "teacher-resource" });
    fireEvent.click(screen.getByRole("button", { name: "Resource runtime" }));
    expect(post.mock.calls.filter(([message]) => message.type === "playback")).toHaveLength(1);
  });
});
