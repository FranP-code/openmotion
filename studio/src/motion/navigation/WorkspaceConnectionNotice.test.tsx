// @vitest-environment happy-dom
import { createFakeHost } from "@opendesignai/contracts/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount } from "../App";
import { StandaloneSlotsContext } from "../StandaloneSlotsContext";
import { setCachedCloudDisklessMode } from "../runtime/cloudRuntime";

const NOTICE = "The service is temporarily unavailable. We will keep trying to reconnect.";
const html = (status: number) => () => new Response(`<html>${status}</html>`, { status });
const json = (status: number, body: unknown) => () => Response.json(body, { status });
const rejects = (message: string) => () => {
  throw new TypeError(message);
};

let element: HTMLDivElement;
let handle: ReturnType<typeof mount> | undefined;
let respond: () => Response;
let held: Promise<void> | undefined;
const fetchMock = vi.fn(async () => {
  await held;
  return respond();
});

const notice = () =>
  [...document.querySelectorAll('[role="alert"]')].find((node) =>
    node.textContent?.includes(NOTICE),
  );
const retryButton = () =>
  [...notice()!.querySelectorAll("button")].find((button) => button.textContent === "Retry")!;
const settledReads = async (after = 0) => {
  await vi.waitFor(() => expect(fetchMock.mock.results.length).toBeGreaterThan(after + 1));
  await act(async () => {
    await Promise.allSettled(fetchMock.mock.results.map((result) => result.value));
  });
};

async function mountMotion(options?: Parameters<typeof mount>[2]) {
  history.replaceState(null, "", "/motion/explore");
  const host = createFakeHost({ product: "motion", basePath: "/motion" });
  await act(async () => {
    handle = mount(element, host.context(), options);
    await handle.ready;
  });
  return host;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  setCachedCloudDisklessMode(false);
  respond = html(503);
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

it.each([
  ["a 503 page from the gateway", html(503)],
  ["a 502 page from the gateway", html(502)],
  ["a JSON 503 with its own error text", json(503, { error: "Service Unavailable" })],
  ["a JSON 502 with its own error text", json(502, { error: "Bad Gateway" })],
  ["a rejected fetch in Chrome", rejects("Failed to fetch")],
  ["a rejected fetch in Safari", rejects("Load failed")],
  ["a rejected fetch in Firefox", rejects("NetworkError when attempting to fetch resource.")],
])(
  "shows the outage notice for %s and clears it after recovery",
  async (_name, failure) => {
    respond = failure;
    await mountMotion();
    await vi.waitFor(() => expect(notice()).toBeTruthy());
    expect(element.querySelector(".motion-workspace")).toBeTruthy();

    respond = json(401, {});
    await vi.waitFor(() => expect(notice()).toBeUndefined(), { timeout: 8000 });
  },
  12_000,
);

it.each([
  ["a 404 page", html(404)],
  ["a 403 page", html(403)],
  ["a 500 page", html(500)],
  ["a JSON 500", json(500, { error: "Internal Server Error" })],
  ["a 504 page", html(504)],
  ["an unrelated TypeError", rejects("Cannot read properties of undefined")],
])("does not show the outage notice for %s", async (_name, failure) => {
  respond = failure;
  await mountMotion();
  await settledReads();
  expect(notice()).toBeUndefined();
});

it("recovers to a signed-in workspace when the reads return 200", async () => {
  await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  respond = json(200, { activeId: "", projects: [], sessions: [] });
  await act(async () => retryButton().click());
  await vi.waitFor(() => expect(notice()).toBeUndefined());
  await settledReads();
  expect(notice()).toBeUndefined();
  expect(element.querySelector(".motion-workspace")).toBeTruthy();
});

it("hides the notice while a retry runs and shows it again when the retry fails", async () => {
  await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  let release = () => {};
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = fetchMock.mock.calls.length;
  await act(async () => retryButton().click());
  await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
  await vi.waitFor(() => expect(notice()).toBeUndefined());
  await act(async () => release());
  await vi.waitFor(() => expect(notice()).toBeTruthy());
});

it("translates the Retry action when the host language changes", async () => {
  const host = await mountMotion();
  await vi.waitFor(() => expect(notice()).toBeTruthy());
  await act(async () => void host.emit("i18n@1", "localeChanged", { locale: "zh-CN" }));
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('[role="alert"] button')].map((button) => button.textContent),
    ).toContain("重试"),
  );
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

it("stays silent outside the platform shell when no overlays are provided", async () => {
  await mountMotion({ rootOptions: {}, overlay: null, wrapRoot: (app) => app });
  await settledReads();
  expect(notice()).toBeUndefined();
});
