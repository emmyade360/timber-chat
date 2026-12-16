// The signed-in account as the server knows it (bio, privacy, Explore), shared by
// the Profile tab and its pages so each opens with the last known values.
import { useCallback, useEffect, useState } from "react";

let cached = null;
const listeners = new Set();
const publish = (next) => {
  cached = next;
  listeners.forEach((listener) => listener(next));
};

export function useMe(services) {
  const [me, setMe] = useState(cached);

  const reload = useCallback(() => services?.session.authed("/api/me").then(publish).catch(() => {}), [services]);

  useEffect(() => {
    listeners.add(setMe);
    reload();
    const stop = services?.client.subscribe((type, status) => { if (type === "status" && status === "online") reload(); });
    return () => { listeners.delete(setMe); stop?.(); };
  }, [services, reload]);

  /** Shows a change at once; the caller saves it and calls this again to undo on failure. */
  const patch = useCallback((changes) => publish({ ...(cached || {}), ...changes }), []);
  return { me, reload, patch };
}

export const clearMe = () => publish(null);
