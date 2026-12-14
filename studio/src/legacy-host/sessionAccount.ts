import type { SessionAccount } from "@opendesignai/contracts";
import { isCloudWebMode } from "../motion/runtime/entitlementModalBus";

type AccountSummary = {
  state?: string;
  userId?: string;
  user?: { name?: string; email?: string; avatarUrl?: string };
  activeWorkspace?: NonNullable<SessionAccount["workspace"]> | null;
};

export function toSessionAccount(summary?: AccountSummary | null): SessionAccount {
  const guestMode = isCloudWebMode();
  if (summary?.state === "signed-out") return { state: "signed-out", guestMode };
  if (summary?.state === "reauth-required") return { state: "reauth-required", guestMode };
  if (summary?.state !== "signed-in") return { state: "unavailable", guestMode };
  const { activeWorkspace, user } = summary;
  // An account without a unique id carries no user, so private caches stay unscoped.
  const id = summary.userId ?? user?.email;
  return {
    state: "signed-in",
    guestMode,
    user: id
      ? {
          id,
          name: user?.name ?? undefined,
          email: user?.email ?? undefined,
          avatarUrl: user?.avatarUrl,
        }
      : undefined,
    workspace: activeWorkspace
      ? { id: activeWorkspace.id, name: activeWorkspace.name, role: activeWorkspace.role }
      : undefined,
  };
}
