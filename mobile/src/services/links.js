// Group invite links. The code is the secret; the address just points at the app.
export const INVITE_BASE = "https://timbachat.vercel.app/join";

export const inviteLink = (code) => `${INVITE_BASE}/${code}`;

/**
 * The invite code inside anything a person might paste: the whole link, the
 * app's own timbachat:// link (or the legacy timberchat:// form), or the bare code.
 */
export function inviteCodeFrom(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const match = raw.match(/(?:\/join\/|(?:timbachat|timberchat):\/\/join\/)([A-Za-z0-9_-]{8,64})/);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : null;
}
