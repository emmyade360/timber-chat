import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, Pressable, StyleSheet, View } from "react-native";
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

function ControlButton({ icon, label, onPress, active, disabled }) {
  return (
    <View style={styles.control}>
      <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!active, disabled: !!disabled }}
        style={({ pressed }) => [styles.controlButton, active && styles.controlOn, pressed && { opacity: 0.8 }, disabled && { opacity: 0.4 }]}>
        <Icon name={icon} size={24} color={active ? colors.night : "#FFFFFF"} strokeWidth={2} />
      </Pressable>
      <T weight="medium" style={styles.controlLabel}>{label}</T>
    </View>
  );
}

function BigButton({ icon, label, color, onPress }) {
  return (
    <View style={styles.control}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
        style={({ pressed }) => [styles.bigButton, { backgroundColor: color }, pressed && { opacity: 0.85 }]}>
        <Icon name={icon} size={32} color="#FFFFFF" strokeWidth={2.1} />
      </Pressable>
      <T weight="semibold" style={styles.controlLabel}>{label}</T>
    </View>
  );
}

/** A soft ring that breathes around the avatar while a call is waiting to connect. */
function Pulse({ active, size }) {
  const [scale] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!active) return undefined;
    let loop = null;
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce) return;
      loop = Animated.loop(Animated.sequence([
        Animated.timing(scale, { toValue: 1.18, duration: 1100, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: 1100, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]));
      loop.start();
    }).catch(() => {});
    return () => { loop?.stop(); scale.setValue(1); };
  }, [active, scale]);
  return <Animated.View style={[styles.pulse, { width: size, height: size, borderRadius: size / 2, transform: [{ scale }] }]} />;
}

export default function CallScreen({ call }) {
  const { services } = useApp();
  const calls = services.calls;
  const [now, setNow] = useState(Date.now);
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

  // On a live video call the controls step aside after a few seconds; a tap brings them back.
  const [chrome, setChrome] = useState(true);
  useEffect(() => {
    if (!showRemoteVideo || !chrome) return undefined;
    const timer = setTimeout(() => setChrome(false), 5000);
    return () => clearTimeout(timer);
  }, [showRemoteVideo, chrome]);
  const showChrome = !showRemoteVideo || chrome;
  const waiting = ringingIn || outgoingWait;

  return (
    <View style={styles.root}>
      {showRemoteVideo ? <RTCView streamURL={remoteUrl} objectFit="cover" style={StyleSheet.absoluteFill} /> : null}
      {video && localUrl && !call.cameraOff && call.state !== "ended" ? (
        <RTCView streamURL={localUrl} objectFit="cover" mirror zOrder={1} style={showRemoteVideo ? styles.selfView : StyleSheet.absoluteFill} />
      ) : null}
      {video && !showRemoteVideo ? <View style={styles.scrim} /> : null}
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setChrome(true)} disabled={!showRemoteVideo} accessible={false} />

      <SafeAreaView style={styles.overlay} edges={["top", "bottom"]} pointerEvents="box-none">
        {showChrome ? (
          <View style={styles.secure}>
            <Icon name="lock" size={13} color={colors.nightSoft} />
            <T style={styles.secureText}>End-to-end encrypted</T>
          </View>
        ) : null}

        {showRemoteVideo ? (
          showChrome ? (
            <View style={styles.videoTitle}>
              <T weight="bold" style={{ color: "#FFFFFF", fontSize: 17 }} numberOfLines={1}>{call.peer.username}</T>
              <T style={styles.timer}>{status}</T>
            </View>
          ) : null
        ) : (
          <View style={styles.identity}>
            <View style={styles.avatarWrap}>
              <Pulse active={waiting} size={164} />
              <Avatar name={call.peer.username} size={124} />
            </View>
            <T weight="heavy" style={styles.name} numberOfLines={1}>{call.peer.username}</T>
            <T style={styles.status} accessibilityLiveRegion="polite">{status}</T>
          </View>
        )}

        <View style={{ flex: 1 }} pointerEvents="none" />

        {ringingIn ? (
          <View style={styles.answerRow}>
            <BigButton icon="hangup" label="Decline" color={colors.danger} onPress={() => calls.decline()} />
            <BigButton icon={video ? "video" : "phone"} label="Accept" color={colors.online} onPress={() => calls.answer()} />
          </View>
        ) : null}

        {(outgoingWait || live) && showChrome ? (
          <View style={styles.panel}>
            <View style={styles.controls}>
              {video ? null : <ControlButton icon="speaker" label="Speaker" active={speaker} onPress={toggleSpeaker} />}
              <ControlButton icon={call.muted ? "micOff" : "mic"} label={call.muted ? "Unmute" : "Mute"} active={call.muted} onPress={() => calls.setMuted(!call.muted)} />
              {video ? (
                <>
                  <ControlButton icon={call.cameraOff ? "videoOff" : "video"} label={call.cameraOff ? "Camera on" : "Camera"} active={call.cameraOff} onPress={() => calls.setCameraOff(!call.cameraOff)} />
                  <ControlButton icon="flip" label="Flip" onPress={() => calls.switchCamera()} disabled={call.cameraOff} />
                </>
              ) : null}
            </View>
            <Pressable onPress={() => calls.hangUp()} accessibilityRole="button" accessibilityLabel="End call"
              style={({ pressed }) => [styles.endButton, pressed && { opacity: 0.85 }]}>
              <Icon name="hangup" size={30} color="#FFFFFF" strokeWidth={2.1} />
            </Pressable>
          </View>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.night, zIndex: 50 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(11,18,54,0.6)" },
  overlay: { flex: 1, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 20 },
  secure: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "center", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.08)" },
  secureText: { color: colors.nightSoft, fontSize: 12 },
  identity: { alignItems: "center", marginTop: 56, gap: 6 },
  avatarWrap: { width: 164, height: 164, alignItems: "center", justifyContent: "center", marginBottom: 18 },
  pulse: { position: "absolute", borderWidth: 1.5, borderColor: colors.nightDim, backgroundColor: "rgba(174,183,224,0.08)" },
  name: { color: "#FFFFFF", fontSize: 30, letterSpacing: -0.5 },
  status: { color: colors.nightSoft, fontSize: 16, textAlign: "center", fontVariant: ["tabular-nums"] },
  videoTitle: { alignSelf: "flex-start", marginTop: 12, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: "rgba(11,18,54,0.55)", maxWidth: "62%" },
  timer: { color: colors.nightSoft, fontSize: 13, fontVariant: ["tabular-nums"] },
  answerRow: { flexDirection: "row", justifyContent: "space-around", paddingHorizontal: 12, paddingBottom: 12 },
  panel: { borderRadius: 32, paddingTop: 18, paddingBottom: 20, paddingHorizontal: 12, backgroundColor: "rgba(255,255,255,0.08)", gap: 18, alignItems: "center" },
  controls: { flexDirection: "row", justifyContent: "center", gap: 10, alignSelf: "stretch" },
  control: { alignItems: "center", gap: 8, minWidth: 76 },
  controlButton: { width: 58, height: 58, borderRadius: 29, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  controlOn: { backgroundColor: "#FFFFFF" },
  controlLabel: { color: "#FFFFFF", fontSize: 12 },
  bigButton: { width: 74, height: 74, borderRadius: 37, alignItems: "center", justifyContent: "center" },
  endButton: { width: 68, height: 68, borderRadius: 34, backgroundColor: colors.danger, alignItems: "center", justifyContent: "center" },
  selfView: { position: "absolute", top: 64, right: 16, width: 104, height: 150, borderRadius: 18, overflow: "hidden", zIndex: 2 },
});
