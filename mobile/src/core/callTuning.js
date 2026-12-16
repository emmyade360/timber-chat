// Settings for clear calls on weak mobile data (from the Portfolio Inbox app).
//
// Opus reads its settings from the SDP the *other* side sends, so each phone
// writes them into the description it shares, never into its own:
//   - 24 kbps mono voice, clear for speech at a fraction of a video call's data
//   - in-band FEC rebuilds lost packets, the main cause of choppy audio on mobile
//   - DTX sends almost nothing during silence
const OPUS_PARAMS = { stereo: "0", "sprop-stereo": "0", useinbandfec: "1", usedtx: "1", maxaveragebitrate: "24000" };
export const MAX_AUDIO_BITRATE = 32000;
/** Video starts small: 360p at 15 fps, at most 350 kbps. */
export const MAX_VIDEO_BITRATE = 350000;
export const VIDEO_CONSTRAINTS = { width: 640, height: 360, frameRate: 15, facingMode: "user" };

export function tuneOpus(sdp) {
  const rtpmap = sdp.match(/a=rtpmap:(\d+) opus\/48000[^\r\n]*/i);
  if (!rtpmap) return sdp;
  const pt = rtpmap[1];
  const fmtpPattern = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const existing = sdp.match(fmtpPattern);
  const params = new Map(
    (existing ? existing[1].split(";") : [])
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        const index = item.indexOf("=");
        return index < 0 ? [item, ""] : [item.slice(0, index), item.slice(index + 1)];
      }),
  );
  Object.entries(OPUS_PARAMS).forEach(([key, value]) => params.set(key, value));
  const line = `a=fmtp:${pt} ${[...params].map(([key, value]) => (value === "" ? key : `${key}=${value}`)).join(";")}`;
  return existing ? sdp.replace(fmtpPattern, line) : sdp.replace(rtpmap[0], `${rtpmap[0]}\r\n${line}`);
}

/** Caps send rates and marks voice high priority. */
export async function tuneSenders(pc) {
  await Promise.all(pc.getSenders().map(async (sender) => {
    const kind = sender.track?.kind;
    if (kind !== "audio" && kind !== "video") return;
    try {
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) return;
      parameters.encodings.forEach((encoding) => {
        encoding.maxBitrate = kind === "audio" ? MAX_AUDIO_BITRATE : MAX_VIDEO_BITRATE;
        if (kind === "audio") {
          encoding.priority = "high";
          encoding.networkPriority = "high";
        } else {
          encoding.maxFramerate = 15;
        }
      });
      await sender.setParameters(parameters);
    } catch {
      // Older WebRTC builds reject some fields; the SDP settings still apply.
    }
  }));
}
