import { useEffect, useEffectEvent } from "react";
import type { useSessionClient } from "./sessionSdk";
import { subscribePrivateCacheInvalidation } from "./swrCache";

/** Runs the handler when the signed-in account changes in this tab or is retired by another one. */
export function useAccountChange(
  session: ReturnType<typeof useSessionClient>,
  onAccountChanged: () => void,
): void {
  const handle = useEffectEvent(onAccountChanged);
  useEffect(() => {
    const unsubscribe = subscribePrivateCacheInvalidation(() => handle());
    const off = session?.on("accountChanged", () => handle());
    return () => {
      unsubscribe();
      off?.();
    };
  }, [session]);
}
