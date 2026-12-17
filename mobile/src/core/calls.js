// One-to-one voice and video calls over WebRTC.
//
// The relay only carries setup messages (offer, answer, ICE candidates), and each
// one is sealed with the conversation key, so the server never sees an SDP. Media
// goes phone to phone, or through TURN when a network blocks that, encrypted by
// WebRTC itself (DTLS-SRTP). WebRTC is passed in, so the same code runs in the app
// (react-native-webrtc) and in a browser test.
import { open, seal } from "../crypto/envelope.ts";
import { tuneOpus, tuneSenders, VIDEO_CONSTRAINTS } from "./callTuning.js";
import { uuid } from "./chat.js";

export const RING_MS = 45000;
/** A call nobody's phone has reported ringing within this long didn't reach them. */
export const UNREACHED_MS = 30000;
const DISCONNECT_GRACE_MS = 20000;
const ICE_CACHE_MS = 5 * 60 * 1000;
const MAX_SIGNAL_BYTES = 48 * 1024;
const FALLBACK_ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

/** How the other side's `call.end` reason reads on this phone. */
const REMOTE_END = { declined: "declined", busy: "busy", no_answer: "missed", unavailable: "unavailable", failed: "failed", hangup: "ended" };

const deniedAccess = (error) => error?.name === "NotAllowedError" || /permission/i.test(error?.message || "");

export function createCallManager({ chat, session, identity, repo, webrtc, now = Date.now }) {
  const { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, mediaDevices } = webrtc;
  const listeners = new Set();
  let call = null;
  let currentSnapshot = null;
  let iceCache = null;

  const snapshot = () => (call ? {
    id: call.id,
    conversationId: call.conversationId,
    peer: { id: call.peer.id, username: call.peer.username },
    media: call.media,
    direction: call.direction,
    state: call.state, // calling | ringing | connecting | active | ended
    reason: call.reason || null,
    connectedAt: call.connectedAt || null,
    localStream: call.localStream || null,
    remoteStream: call.remoteStream || null,
    muted: !!call.muted,
    speaker: !!call.speaker,
    cameraOff: !!call.cameraOff,
  } : null);
  const emit = () => {
    const current = snapshot();
    currentSnapshot = current;
    listeners.forEach((listener) => listener(current));
  };

  const contactFor = (conversationId) => repo.contactByConversation(conversationId);

  function sealSignal(conversationId, payload) {
    const contact = contactFor(conversationId);
    return seal({ key: chat.keyFor(contact), conversationId, senderId: identity.userId, payload, maxCiphertextBytes: MAX_SIGNAL_BYTES });
  }
  function openSignal(conversationId, from, envelope) {
    const contact = contactFor(conversationId);
    if (!contact || contact.id !== from) throw new Error("Not a call from a contact.");
    return open({ key: chat.keyFor(contact), conversationId, senderId: from, envelope });
  }
  function signal(type, extra, payload) {
    return chat.sendSignal(type, { conversation_id: call.conversationId, call_id: call.id, ...extra, ...(payload ? sealSignal(call.conversationId, payload) : {}) });
  }

  async function iceServers() {
    if (iceCache && now() - iceCache.at < ICE_CACHE_MS) return iceCache.servers;
    try {
      const { ice_servers: servers } = await session.authed("/api/webrtc/ice-servers");
      iceCache = { at: now(), servers: servers?.length ? servers : FALLBACK_ICE };
    } catch {
      return FALLBACK_ICE;
    }
    return iceCache.servers;
  }

  function clearTimers(target) {
    clearTimeout(target.ringTimer);
    clearTimeout(target.reachTimer);
    clearTimeout(target.dropTimer);
  }

  function finish(reason) {
    if (!call || call.state === "ended") return;
    const ending = call;
    clearTimers(ending);
    ending.localStream?.getTracks().forEach((track) => track.stop());
    try { ending.pc?.close(); } catch {}
    ending.pc = null;
    ending.state = "ended";
    ending.reason = reason;
    ending.localStream = null;
    ending.remoteStream = null;
    emit();
  }

  async function addCandidate(candidate) {
    try {
      await call.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  }

  async function flushCandidates() {
    const pending = call.pendingCandidates.splice(0);
    for (const candidate of pending) await addCandidate(candidate);
  }

  async function connectPeer(media) {
    const target = call;
    const stream = await mediaDevices.getUserMedia({ audio: true, video: media === "video" ? VIDEO_CONSTRAINTS : false });
    if (call !== target || target.state === "ended") {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error("The call ended.");
    }
    target.localStream = stream;
    const pc = new RTCPeerConnection({ iceServers: await iceServers() });
    target.pc = pc;
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    pc.addEventListener("icecandidate", (event) => {
      const candidate = event.candidate;
      if (!candidate || call !== target) return;
      signal("call.ice-candidate", {}, { t: "ice", candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
    });
    pc.addEventListener("track", (event) => {
      if (call !== target) return;
      target.remoteStream = event.streams?.[0] || target.remoteStream;
      emit();
    });
    pc.addEventListener("connectionstatechange", () => {
      if (call !== target || target.state === "ended") return;
      const state = pc.connectionState;
      if (state === "connected") {
        clearTimeout(target.dropTimer);
        if (target.state !== "active") {
          target.state = "active";
          target.connectedAt = now();
          clearTimeout(target.ringTimer);
          emit();
        }
      } else if (state === "failed") {
        hangUp("failed");
      } else if (state === "disconnected") {
        // Mobile data often drops for a few seconds; WebRTC recovers if given time.
        clearTimeout(target.dropTimer);
        target.dropTimer = setTimeout(() => {
          if (call === target && pc.connectionState !== "connected") hangUp("failed");
        }, DISCONNECT_GRACE_MS);
      }
    });
    emit();
    return pc;
  }

  /** An offer that arrived live, or one fetched after a push woke the app. */
  function receiveOffer(payload, candidates = []) {
    if (call && call.state !== "ended") {
      if (call.id !== payload.call_id) {
        chat.sendSignal("call.end", { conversation_id: payload.conversation_id, call_id: payload.call_id, reason: "busy" });
      }
      return null;
    }
    let offer;
    try {
      offer = openSignal(payload.conversation_id, payload.from, payload);
    } catch {
      return null;
    }
    if (offer.t !== "call-offer" || typeof offer.sdp !== "string") return null;
    const pendingCandidates = [];
    for (const sealed of candidates) {
      try {
        const candidate = openSignal(payload.conversation_id, payload.from, sealed);
        if (candidate.t === "ice") pendingCandidates.push(candidate);
      } catch {}
    }
    call = {
      id: payload.call_id,
      conversationId: payload.conversation_id,
      peer: contactFor(payload.conversation_id),
      media: payload.media === "video" ? "video" : "audio",
      speaker: payload.media === "video",
      direction: "incoming",
      state: "ringing",
      offerSdp: offer.sdp,
      pendingCandidates,
    };
    const target = call;
    target.ringTimer = setTimeout(() => {
      if (call === target && target.state === "ringing") finish("missed");
    }, Math.max(1000, RING_MS - (payload.ringing_for_ms || 0)));
    signal("call.ringing", {});
    emit();
    return target.id;
  }

  function handleFrame({ type, payload }) {
    if (type === "call.offer") {
      receiveOffer(payload);
      return;
    }
    if (!call || payload.call_id !== call.id || call.state === "ended") return;
    switch (type) {
      case "call.ringing":
        if (call.state === "calling") {
          call.state = "ringing";
          emit();
        }
        break;
      case "call.answer": {
        let answer;
        try {
          answer = openSignal(call.conversationId, payload.from, payload);
        } catch {
          return;
        }
        if (answer.t !== "call-answer" || !call.pc) return;
        clearTimeout(call.ringTimer);
        call.state = "connecting";
        emit();
        const target = call;
        call.pc
          .setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: answer.sdp }))
          .then(() => { if (call === target) return flushCandidates(); })
          .catch(() => hangUp("failed"));
        break;
      }
      case "call.ice-candidate": {
        let candidate;
        try {
          candidate = openSignal(call.conversationId, payload.from, payload);
        } catch {
          return;
        }
        if (candidate.t !== "ice") return;
        if (call.pc?.remoteDescription) addCandidate(candidate);
        else call.pendingCandidates.push(candidate);
        break;
      }
      case "call.end":
        finish(REMOTE_END[payload.reason] || "ended");
        break;
      default:
    }
  }

  chat.subscribe((type, frame) => {
    if (type === "call") handleFrame(frame);
  });

  /** Ends the call for both phones. `local` overrides what this phone shows. */
  function hangUp(reason = "hangup", local) {
    if (!call || call.state === "ended") return;
    const wire = reason === "missed" ? "no_answer" : reason;
    try {
      signal("call.end", { reason: ["hangup", "declined", "busy", "unavailable", "no_answer", "failed"].includes(wire) ? wire : "hangup" });
    } catch {}
    finish(local || (reason === "hangup" ? "ended" : reason));
  }

  return {
    get current() { return currentSnapshot; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async start(conversationId, media = "audio") {
      if (call && call.state !== "ended") throw new Error("You're already on a call.");
      const peer = contactFor(conversationId);
      if (!peer) throw new Error("You can only call your contacts.");
      call = { id: uuid(), conversationId, peer, media, direction: "outgoing", state: "calling", speaker: media === "video", pendingCandidates: [] };
      const target = call;
      emit();
      try {
        const pc = await connectPeer(media);
        const offer = await pc.createOffer({});
        await pc.setLocalDescription(offer);
        if (!signal("call.offer", { media }, { t: "call-offer", sdp: tuneOpus(offer.sdp) })) {
          finish("offline");
          return target.id;
        }
        tuneSenders(pc);
        target.ringTimer = setTimeout(() => {
          if (call === target && (target.state === "calling" || target.state === "ringing")) hangUp("missed");
        }, RING_MS);
        // "Calling…" means their phone hasn't been reached (off, or no data). If it
        // never starts ringing, end the call rather than ring into the void.
        target.reachTimer = setTimeout(() => {
          if (call === target && target.state === "calling") hangUp("unavailable", "unreachable");
        }, UNREACHED_MS);
      } catch (error) {
        if (call === target) {
          const permissionDenied = deniedAccess(error);
          hangUp(permissionDenied ? "unavailable" : "failed", permissionDenied ? "no-permission" : "failed");
        }
        // The call screen needs a rejected start promise so the caller can give
        // the person an actionable error. The old code converted every startup
        // failure into a resolved promise, leaving only a briefly-rendered
        // "Call ended" screen and no recovery path.
        throw error;
      }
      return target.id;
    },

    async answer() {
      if (!call || call.direction !== "incoming" || call.state !== "ringing") return;
      const target = call;
      clearTimeout(target.ringTimer);
      target.state = "connecting";
      emit();
      try {
        const pc = await connectPeer(target.media);
        await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: target.offerSdp }));
        await flushCandidates();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        signal("call.answer", {}, { t: "call-answer", sdp: tuneOpus(answer.sdp) });
        tuneSenders(pc);
      } catch (error) {
        if (call === target) hangUp(deniedAccess(error) ? "unavailable" : "failed", deniedAccess(error) ? "no-permission" : "failed");
      }
    },

    decline() {
      if (call?.direction === "incoming" && call.state === "ringing") hangUp("declined");
    },
    hangUp: () => hangUp("hangup"),

    /** Calls ringing for this phone that it missed live, e.g. after a push woke the app. */
    async loadPending(callId) {
      const pending = await session.authed("/api/calls/pending");
      const match = pending.find((item) => !callId || item.call_id === callId);
      if (!match) return null;
      return receiveOffer({ ...match, ...match.offer, from: match.from }, match.candidates);
    },

    setMuted(muted) {
      if (!call) return;
      call.muted = muted;
      call.localStream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
      emit();
    },
    setSpeaker(speaker) {
      if (!call) return;
      call.speaker = !!speaker;
      emit();
    },
    setCameraOff(off) {
      if (!call) return;
      call.cameraOff = off;
      call.localStream?.getVideoTracks().forEach((track) => { track.enabled = !off; });
      emit();
    },
    switchCamera() {
      call?.localStream?.getVideoTracks().forEach((track) => track._switchCamera?.());
    },
    /** Forget an ended call once its screen is closed. */
    dismiss() {
      if (call?.state === "ended") {
        call = null;
        emit();
      }
    },
  };
}
