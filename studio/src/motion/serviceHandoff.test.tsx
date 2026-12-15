// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { projectInstruction, sessionInstruction } from "../../../shared/conversation";
import { connectServiceBase } from "../../../shared/motion-service-url";
import type { GalleryTemplate } from "../../../shared/catalog";
import { templateHandoffPrompt } from "./templateHandoff";
import { TemplateCopiedHandoffCard } from "./TemplateHandoffInfo";
import { hubVideoPrompt } from "./HubVideoWall";
import { gemini4Videos } from "./gemini4Videos";
import { declareCloudDisklessMode } from "./runtime/cloudRuntime";

it.each(["", "/motion/_svc"])("links handoff surfaces to the same install guide (%s)", (base) => {
  const disconnect = connectServiceBase(base);
  const clearCloud = declareCloudDisklessMode(true);
  try {
    const previewUrl = location.origin + (base ? "/motion" : "");
    const expected = location.origin + base + "/install.md";
    const conversation = previewUrl + "/editor/p?session=s";
    expect(sessionInstruction(conversation, "s", "Continue")).toContain(expected);
    expect(projectInstruction(conversation, "Continue")).toContain(expected);
    const template = { id: "test", title: "Demo", tags: [] } as unknown as GalleryTemplate;
    expect(
      templateHandoffPrompt(template, "en", { previewUrl, transport: { type: "streamable-http" } }),
    ).toContain(expected);
    expect(templateHandoffPrompt(template, "en")).toContain(expected);
    expect(hubVideoPrompt(gemini4Videos[0], "Demo", "en")).toContain(expected);
    const card = renderToStaticMarkup(<TemplateCopiedHandoffCard onDismiss={vi.fn()} />);
    expect(card).toContain(`href="${expected}"`);
  } finally {
    clearCloud();
    disconnect();
  }
});
