// @vitest-environment happy-dom
import { createFakeHost } from "@opendesignai/contracts/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount } from "../App";
import { StandaloneSlotsContext } from "../StandaloneSlotsContext";
import { setCachedCloudDisklessMode } from "../runtime/cloudRuntime";

const NOTICE = "The service is temporarily unavailable. We will keep trying to reconnect.";

let element: HTMLDivElement;
let handle: ReturnType<typeof mount> | undefined;
let available: boolean;
let held: Promise<void> | undefined;
const fetchMock = vi.fn(async () => {
  await held;
  return available
    ? Response.json({}, { status: 401 })
    : new Response("<html>503 Service Temporarily Unavailable</html>", { status: 503 });
});

const notice = () =>
  [...document.querySelectorAll('[role="alert"]')].find((node) =>
    node.textContent?.includes(NOTICE),
  );
const workspaceReads = () => fetchMock.mock.calls.length;

async function mountMotion(wrapRoot?: Parameters<typeof mount>[2]) {
  history.replaceState(null, "", "/motion/explore");
  const host = createFakeHost({ product: "motion", basePath: "/motion" });
  await act(async () => {
    handle = mount(element, host.context(), wrapRoot);
    await handle.ready;
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  setCachedCloudDisklessMode(false);
  available = false;
  held = undefined;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => handle?.unmount());
  handle = undefined;
  element.remove();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("tells the user when Motion APIs are unavailable and recovers on retry", async () => {
  await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  expect(element.querySelector(".motion-workspace")).toBeTruthy();

  const before = workspaceReads();
  available = true;
  const retry = [...notice()!.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  await act(async () => retry!.click());
  await vi.waitFor(() => expect(workspaceReads()).toBeGreaterThan(before));
  await vi.waitFor(() => expect(notice()).toBeUndefined());
});

it("clears the notice when a scheduled reconnect succeeds", async () => {
  await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  available = true;
  await vi.waitFor(() => expect(notice()).toBeUndefined(), { timeout: 8000 });
}, 12_000);

it("shows the notice again when a retry still fails", async () => {
  await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  let release = () => {};
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const retry = [...notice()!.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  await act(async () => retry!.click());
  await vi.waitFor(() => expect(notice()).toBeUndefined());
  await act(async () => release());
  await vi.waitFor(() => expect(notice()).toBeTruthy());
});

it("leaves the outage notice to the host overlays when they are provided", async () => {
  const overlays = vi.fn((_props: { reconnecting: boolean }) => null);
  await mountMotion({
    rootOptions: {},
    overlay: null,
    wrapRoot: (app) => (
      <StandaloneSlotsContext.Provider value={{ frameOverlays: overlays }}>
        {app}
      </StandaloneSlotsContext.Provider>
    ),
  });
  await vi.waitFor(() => expect(overlays.mock.lastCall?.[0].reconnecting).toBe(true));
  expect(notice()).toBeUndefined();
});
