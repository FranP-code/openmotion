import assert from "node:assert/strict";
import { test } from "node:test";
import { projectInstruction, sessionInstruction } from "../../shared/conversation.ts";
import { connectServiceBase } from "../../shared/motion-service-url.ts";

test("conversation handoffs keep the supplied project URL and reset the guide after unmount", () => {
  const host = "https://studio.example.test";
  const url = host + "/motion/editor/example?session=s#draft";
  for (const base of ["", "/motion/_svc", ""]) {
    const disconnect = connectServiceBase(base);
    try {
      for (const text of [projectInstruction(url, "Edit"), sessionInstruction(url, "s", "Edit")]) {
        assert.ok(text.includes(url));
        assert.ok(text.includes(host + base + "/install.md"));
      }
      assert.doesNotMatch(projectInstruction("file:///tmp/demo", "Edit"), /install\.md/);
    } finally {
      disconnect();
    }
  }
});
