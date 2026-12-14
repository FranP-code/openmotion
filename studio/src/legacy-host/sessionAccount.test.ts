import { expect, it } from "vitest";
import { toSessionAccount } from "./sessionAccount";

it("maps a signed-in summary to its unique account id", () => {
  expect(
    toSessionAccount({
      state: "signed-in",
      userId: "fixture-user",
      user: { name: "Fixture", email: "fixture@example.test" },
    }).user,
  ).toMatchObject({ id: "fixture-user", name: "Fixture", email: "fixture@example.test" });
  expect(
    toSessionAccount({ state: "signed-in", user: { email: "fixture@example.test" } }).user?.id,
  ).toBe("fixture@example.test");
});

it("does not invent an account id when the summary has none", () => {
  const account = toSessionAccount({ state: "signed-in", user: { name: "Fixture" } });
  expect(account.state).toBe("signed-in");
  expect(account.user).toBeUndefined();
});
