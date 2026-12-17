// HTTP calls to the TimberChat relay. Platform-free: the app and the Node tests share it.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createApi({ baseUrl, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  async function request(path, { method = "GET", token, body, timeout = timeoutMs, signal } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetchImpl(baseUrl + path, {
        method,
        headers: {
          ...(body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      let json = null;
      try {
        json = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
      }
      if (!response.ok) throw new ApiError(response.status, json?.error || `Request failed (${response.status})`);
      return json;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Offline, DNS, or a server that is still waking up.
      throw new ApiError(0, "Can't reach TimberChat right now.");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  /** True when the server answers its health check within `timeout`. */
  async function health(timeout = 8000, signal) {
    try {
      const body = await request("/health", { timeout, signal });
      return body?.status === "ok";
    } catch {
      return false;
    }
  }

  return { baseUrl, request, health };
}
