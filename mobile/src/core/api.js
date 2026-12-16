// HTTP calls to the TimbaChat relay. Platform-free: the app and the Node tests share it.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createApi({ baseUrl, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  async function request(path, { method = "GET", token, body, timeout = timeoutMs } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let response;
    try {
      response = await fetchImpl(baseUrl + path, {
        method,
        headers: {
          ...(body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch {
      // Offline, DNS, or a server that is still waking up.
      throw new ApiError(0, "Can't reach TimbaChat right now.");
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try {
      json = await response.json();
    } catch {}
    if (!response.ok) throw new ApiError(response.status, json?.error || `Request failed (${response.status})`);
    return json;
  }

  /** True when the server answers its health check within `timeout`. */
  async function health(timeout = 8000) {
    try {
      const body = await request("/health", { timeout });
      return body?.status === "ok";
    } catch {
      return false;
    }
  }

  return { baseUrl, request, health };
}
