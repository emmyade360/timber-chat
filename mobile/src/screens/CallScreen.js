import { useEffect, useState } from "react";
import { AppState, Pressable, StyleSheet, View } from "react-native";
import { RTCView } from "react-native-webrtc";
import { SafeAreaView } from "react-native-safe-area-context";
import { incomingCall } from "../../modules/incoming-call";
import { useApp } from "../app/AppContext";
import { callAudio } from "../services/callAudio";
import { Avatar, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

const ENDED = {
  ended: "Call ended",
  declined: "Declined",
  missed: "No answer",
  busy: "Busy on another call",
  unavailable: "Not available",
  failed: "The connection dropped",
  offline: "You're offline",
  "no-permission": "TimbaChat needs the microphone (and camera for video). Allow them in Settings.",
};

const duration = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

function RoundButton({ icon, label, onPress, color = "rgba(255,255,255,0.14)", active, size = 64 }) {
  return (
    <View style={{ alignItems: "center", gap: 8, width: 84 }}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!active }}
        style={({ pressed }) => [{ width: size, height: size, borderRadius: size / 2, backgroundColor: active ? "#FFFFFF" : color, alignItems: "center", justifyContent: "center" }, pressed && { opacity: 0.8 }]}>
        <Icon name={icon} size={size * 0.42} color={active ? colors.ink : "#FFFFFF"} strokeWidth={2} />
      </Pressable>
      <T weight="semibold" style={{ color: "#FFFFFF", fontSize: 13, textAlign: "center" }}>{label}</T>
    </View>
  );
}

export default function CallScreen({ call }) {
  const { services } = useApp();
  const calls = services.calls;
  const [now, setNow] = useState(Date.now());
  const [speaker, setSpeaker] = useState(call.media === "video");
  const ringingIn = call.direction === "incoming" && call.state === "ringing";
  const outgoingWait = call.direction === "outgoing" && (call.state === "calling" || call.state === "ringing");
  const live = call.state === "connecting" || call.state === "active";
  const video = call.media === "video";

  // Shown over the lock screen only while a call is up.
  useEffect(() => {
    incomingCall.setShowOverLockScreen(true);
    return () => incomingCall.setShowOverLockScreen(false);
  }, []);

  // Incoming: once this screen is visible it takes the ringtone over from the
  // native notification, so the phone never rings twice.
  useEffect(() => {
    if (!ringingIn) {
      incomingCall.cancel(call.id);
      return undefined;
    }
    let ringing = false;
    const takeOver = () => {
      if (ringing || AppState.currentState !== "active") return;
      ringing = true;
      incomingCall.cancel(call.id);
      callAudio.startRingtone();
    };
    takeOver();
    const sub = AppState.addEventListener("change", takeOver);
    return () => {
      sub.remove();
      if (ringing) callAudio.stopRingtone();
    };
  }, [ringingIn, call.id]);

  // Outgoing: ringback until they answer. Live: call audio routing.
  useEffect(() => {
    if (outgoingWait) callAudio.start(call.media, true);
    if (live) {
      callAudio.stopRingback();
      callAudio.start(call.media);
    }
  }, [outgoingWait, live, call.media]);

  useEffect(() => {
    if (call.state !== "ended") return undefined;
    callAudio.stopRingtone();
    callAudio.stop();
    incomingCall.cancel(call.id);
    incomingCall.setShowOverLockScreen(false);
    const timer = setTimeout(() => calls.dismiss(), call.reason === "no-permission" ? 4500 : 1800);
    return () => clearTimeout(timer);
  }, [call.state, call.reason, call.id, calls]);

  useEffect(() => {
    if (call.state !== "active") return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [call.state]);

  const status = {
    calling: "Calling…",
    ringing: call.direction === "incoming" ? (video ? "Incoming video call" : "Incoming voice call") : "Ringing…",
    connecting: "Connecting…",
    active: duration(now - (call.connectedAt || now)),
    ended: ENDED[call.reason] || "Call ended",
  }[call.state];

  const remoteUrl = call.remoteStream?.toURL?.();
  const localUrl = call.localStream?.toURL?.();
  const showRemoteVideo = video && live && remoteUrl;

  const toggleSpeaker = () => {
    callAudio.setSpeaker(!speaker);
    setSpeaker(!speaker);
  };

  return (
    <View style={styles.root}>
      {showRemoteVideo ? <RTCView streamURL={remoteUrl} objectFit="cover" style={StyleSheet.absoluteFill} /> : null}
      {video && localUrl && !call.cameraOff && call.state !== "ended" ? (
        <RTCView streamURL={localUrl} objectFit="cover" mirror zOrder={1} style={showRemoteVideo ? styles.selfSmall : StyleSheet.absoluteFill} />
      ) : null}
      <SafeAreaView style={styles.overlay} edges={["top", "bottom"]}>
        <View style={[styles.top, showRemoteVideo && styles.topOnVideo]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="lock" size={15} color={colors.nightSoft} />
            <T style={{ color: colors.nightSoft, fontSize: 14 }}>TimbaChat {video ? "video" : "voice"} call · encrypted</T>
          </View>
          {!showRemoteVideo ? (
            <View style={{ alignItems: "center", gap: 12, marginTop: 48 }}>
              <Avatar name={call.peer.username} size={132} />
            </View>
          ) : null}
          <T weight="heavy" style={styles.name} numberOfLines={1}>{call.peer.username}</T>
          <T style={styles.status} accessibilityLiveRegion="polite">{status}</T>
        </View>

        <View style={{ flex: 1 }} />

        {ringingIn ? (
          <View style={styles.answerRow}>
            <RoundButton icon="hangup" label="Decline" color={colors.danger} size={76} onPress={() => calls.decline()} />
            <RoundButton icon={video ? "video" : "phone"} label="Answer" color={colors.accent} size={76} onPress={() => calls.answer()} />
          </View>
        ) : null}

        {outgoingWait || live ? (
          <View style={{ gap: 26 }}>
            <View style={styles.controls}>
              <RoundButton icon={call.muted ? "micOff" : "mic"} label={call.muted ? "Unmute" : "Mute"} active={call.muted} onPress={() => calls.setMuted(!call.muted)} />
              {video ? (
                <>
                  <RoundButton icon={call.cameraOff ? "videoOff" : "video"} label={call.cameraOff ? "Camera on" : "Camera off"} active={call.cameraOff} onPress={() => calls.setCameraOff(!call.cameraOff)} />
                  <RoundButton icon="flip" label="Flip" onPress={() => calls.switchCamera()} />
                </>
              ) : (
                <RoundButton icon="speaker" label="Speaker" active={speaker} onPress={toggleSpeaker} />
              )}
            </View>
            <View style={{ alignItems: "center" }}>
              <RoundButton icon="hangup" label="Hang up" color={colors.danger} size={72} onPress={() => calls.hangUp()} />
            </View>
          </View>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.ink, zIndex: 50 },
  overlay: { flex: 1, paddingHorizontal: 24, paddingTop: 24, paddingBottom: 40 },
  top: { alignItems: "center", gap: 10 },
  topOnVideo: { backgroundColor: "rgba(23,23,26,0.55)", borderRadius: 20, paddingVertical: 12, paddingHorizontal: 18, alignSelf: "center" },
  name: { color: "#FFFFFF", fontSize: 32, marginTop: 6 },
  status: { color: colors.nightSoft, fontSize: 16, textAlign: "center", fontVariant: ["tabular-nums"] },
  answerRow: { flexDirection: "row", justifyContent: "space-around" },
  controls: { flexDirection: "row", justifyContent: "center", gap: 18 },
  selfSmall: { position: "absolute", top: 70, right: 16, width: 110, height: 160, borderRadius: 16, overflow: "hidden", zIndex: 2 },
});
