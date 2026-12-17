export const UPDATE_META_URL = "https://timbachat.vercel.app/apk.json";
export const UPDATE_DOWNLOAD_URL = "https://timbachat.vercel.app/#download";

function versionParts(version) {
  return String(version || "0").split(".").map((part) => Number.parseInt(part, 10) || 0).slice(0, 3);
}

export function isNewerVersion(candidate, installed) {
  const next = versionParts(candidate);
  const current = versionParts(installed);
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== current[index]) return next[index] > current[index];
  }
  return false;
}

export async function checkForUpdate(installedVersion, fetchImpl = globalThis.fetch) {
  if (!fetchImpl) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(`${UPDATE_META_URL}?installed=${encodeURIComponent(installedVersion || "0")}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const metadata = await response.json();
    if (!metadata?.version || !isNewerVersion(metadata.version, installedVersion)) return null;
    return { version: String(metadata.version), url: UPDATE_DOWNLOAD_URL };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
