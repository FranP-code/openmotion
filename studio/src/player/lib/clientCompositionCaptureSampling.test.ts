// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { canCaptureCompositionInBrowser, captureSampleTimes, clearClientCompositionCaptureCacheForTest, computeCompositionSampleTimes, createClientCompositionCaptureRequest, peekCachedCompositionCapture, quantizeCompositionFrameCount, seedClientCompositionCaptureForTest, setClientCompositionCaptureCapabilityForTest } from "./clientCompositionCapture";

afterEach(() => {
  setClientCompositionCaptureCapabilityForTest(null);
  clearClientCompositionCaptureCacheForTest();
  vi.restoreAllMocks();
});

describe("clientCompositionCapture", () => {
  it("samples selector filmstrips inside their visible interval in the rendered composition", () => {
    const clip = { selector: "#card", seekTime: 12, duration: 2, frameCount: 2 };
    expect(captureSampleTimes(20, clip)).toEqual([12.5, 13.5]);
    expect(captureSampleTimes(20, { ...clip, frameCount: 1 })).toEqual([13]);
    // A nested composition has its own clock, independent of its parent's start.
    expect(captureSampleTimes(5, { ...clip, seekTime: 2 })).toEqual([2.5, 3.5]);
    expect(captureSampleTimes(20, { ...clip, selector: undefined })).toEqual([5, 15]);
  });

  it("invalidates selector captures across moves and trims while retaining composition covers", () => {
    const input = { projectId: "windows", previewUrl: "/preview", contentRevision: 1, sessionEpoch: 0,
      frameCount: 2, selector: "#card", seekTime: 5, duration: 2 };
    const cached = seedClientCompositionCaptureForTest(input, [new Blob(["old"])]);
    const key = createClientCompositionCaptureRequest(input).key;
    for (const changed of [{ ...input, seekTime: 6 }, { ...input, duration: 1 }]) {
      expect(createClientCompositionCaptureRequest(changed).key).not.toBe(key);
      expect(peekCachedCompositionCapture(changed)).toBeNull();
    }
    expect(peekCachedCompositionCapture(input)).toBe(cached);
    const whole = { ...input, selector: undefined };
    expect(createClientCompositionCaptureRequest(whole).key)
      .toBe(createClientCompositionCaptureRequest({ ...whole, duration: 3 }).key);
  });

  it("clamps partially visible, zero-length and sub-frame selection windows", () => {
    const clip = { selector: "#card", seekTime: 19, duration: 4, frameCount: 4 };
    const times = captureSampleTimes(20, clip);
    expect(times).toHaveLength(4);
    expect(times.every(value => value > 19 && value < 20)).toBe(true);
    expect(captureSampleTimes(20, { ...clip, duration: 0 })).toEqual([19]);
    expect(captureSampleTimes(20, { ...clip, seekTime: 25 })).toEqual([20]);
    expect(captureSampleTimes(20, { ...clip, seekTime: -1, frameCount: 1 })).toEqual([1.5]);
    expect(captureSampleTimes(20, { ...clip, duration: 0.0001 }).every(t => t > 19 && t < 19.0001)).toBe(true);
  });

  it("disables browser capture automatically under HappyDOM unless overridden", () => {
    expect(canCaptureCompositionInBrowser()).toBe(false);
    setClientCompositionCaptureCapabilityForTest(true);
    expect(canCaptureCompositionInBrowser()).toBe(true);
  });

  it("quantizes tile counts into 1 / 2 / 4 / 8 frames and clamps ultra-short clips", () => {
    expect(quantizeCompositionFrameCount(1, 10)).toBe(1);
    expect(quantizeCompositionFrameCount(2, 10)).toBe(2);
    expect(quantizeCompositionFrameCount(3, 10)).toBe(4);
    expect(quantizeCompositionFrameCount(4, 10)).toBe(4);
    expect(quantizeCompositionFrameCount(5, 10)).toBe(8);
    expect(quantizeCompositionFrameCount(20, 60)).toBe(8);
    expect(quantizeCompositionFrameCount(8, 0.3)).toBe(1);
  });

  it("spaces sample timestamps across the clip while avoiding blank start/end edges", () => {
    expect(computeCompositionSampleTimes(48, 1)).toEqual([3]);
    expect(computeCompositionSampleTimes(2, 1)).toEqual([1]);
    expect(computeCompositionSampleTimes(4, 2)).toEqual([1, 3]);
    const times = computeCompositionSampleTimes(10, 4);
    expect(times).toHaveLength(4);
    expect(times[0]).toBeGreaterThan(0);
    expect(times[3]).toBeLessThan(10);
    expect(times).toEqual([0.4, 3.4, 6.4, 9.4]);
  });
});
