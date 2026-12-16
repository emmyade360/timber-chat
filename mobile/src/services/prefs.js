// Read receipts, kept with the chats on this phone. Off works both ways, as
// people expect: you don't send blue ticks and you don't see anyone else's.
import { sharedRepo } from "../data/sharedRepo.js";

const KEY = "read_receipts";
let cached = null;

export function readReceiptsOn() {
  if (cached === null) cached = sharedRepo().getValue(KEY) !== "off";
  return cached;
}

export function setReadReceipts(on) {
  cached = !!on;
  sharedRepo().setValue(KEY, on ? "on" : "off");
}

/** The tick to show for my message, given the setting. */
export const shownStatus = (status) => (status === "read" && !readReceiptsOn() ? "sent" : status);
