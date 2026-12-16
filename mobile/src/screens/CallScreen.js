import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, PanResponder, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { RTCView } from "react-native-webrtc";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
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

/** One round control with a short label under it. */
function Control({ icon, label, onPress, active, disabled, danger, accept, size = 56 }) {
  return (
    <View style={styles.control}>
      <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
        accessibilityState={{ selected: !!active, disabled: !!disabled }} hitSlop={4}
        style={({ pressed }) => [
          styles.controlButton, { width: size, height: size, borderRadius: size / 2 },
          active && styles.controlOn, danger && styles.controlDanger, accept && styles.controlAccept, pressed && { opacity: 0.8 }, disabled && { opacity: 0.4 },
        ]}>
        <Icon name={icon} size={size * 0.42} color={active ? colors.night : "#FFFFFF"} strokeWidth={2} />
      </Pressable>
      <T weight="medium" style={styles.controlLabel} numberOfLines={1}>{label}</T>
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
        Animated.timing(scale, { toValue: 1.16, duration: 1100, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: 1100, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]));
      loop.start();
    }).catch(() => {});
    return () => { loop?.stop(); scale.setValue(1); };
  }, [active, scale]);
  return <Animated.View style={[styles.pulse, { width: size, height: size, borderRadius: size / 2, transform: [{ scale }] }]} />;
}

const MINI_VOICE = { width: 212, height: 64 };
const MINI_VIDEO = { width: 116, height: 168 };
const EDGE = 12;

/**
 * The minimised call: a small card over the app that can be dragged and snaps to
 * the left or right edge. Tap to go back to the call; End is always one tap away.
 */
function MiniCall({ call, status, video, videoUrl, onExpand, onEnd, onMute }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const size = video ? MINI_VIDEO : MINI_VOICE;
  const top = insets.top + 76;
  const bottom = height - insets.bottom - 96 - size.height;
  const [position] = useState(() => new Animated.ValueXY({ x: width - size.width - EDGE, y: top }));

  const responder = useMemo(() => {
    let start = { x: 0, y: 0 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        position.stopAnimation((value) => { start = value; });
      },
      onPanResponderMove: (_, g) => position.setValue({ x: start.x + g.dx, y: start.y + g.dy }),
      onPanResponderRelease: (_, g) => {
        if (Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6) {
          position.setValue(start);
          onExpand();
          return;
        }
        const x = start.x + g.dx + size.width / 2 < width / 2 ? EDGE : width - size.width - EDGE;
        const y = Math.min(Math.max(start.y + g.dy, top), Math.max(top, bottom));
        Animated.spring(position, { toValue: { x, y }, friction: 7, useNativeDriver: false }).start();
      },
    });
  }, [position, size.width, width, top, bottom, onExpand]);

  const ended = call.state === "ended";
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View {...responder.panHandlers} accessibilityRole="button" accessibilityLabel={`Call with ${call.peer.username}, ${status}. Tap to open`}
        style={[video ? styles.miniVideo : styles.miniVoice, size, { transform: position.getTranslateTransform() }]}>
        {video ? (
          <>
            {videoUrl && !ended ? <RTCView streamURL={videoUrl} objectFit="cover" zOrder={1} style={StyleSheet.absoluteFill} /> : (
              <View style={styles.miniVideoEmpty}><Avatar name={call.peer.username} size={52} /></View>
            )}
            <View style={styles.miniVideoBar}>
              <T weight="semibold" style={styles.miniTime} numberOfLines={1}>{status}</T>
            </View>
            {!ended ? (
              <Pressable onPress={onEnd} accessibilityRole="button" accessibilityLabel="End call" hitSlop={6} style={[styles.miniEnd, styles.miniEndVideo]}>
                <Icon name="hangup" size={17} color="#FFFFFF" strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            <Avatar name={call.peer.username} size={40} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T weight="bold" style={{ color: "#FFFFFF", fontSize: 14 }} numberOfLines={1}>{call.peer.username}</T>
              <T style={styles.miniTime} numberOfLines={1}>{status}</T>
            </View>
            {!ended ? (
              <>
                <Pressable onPress={onMute} accessibilityRole="button" accessibilityLabel={call.muted ? "Unmute" : "Mute"} hitSlop={4}
                  style={[styles.miniButton, call.muted && styles.controlOn]}>
                  <Icon name={call.muted ? "micOff" : "mic"} size={17} color={call.muted ? colors.night : "#FFFFFF"} strokeWidth={2.2} />
                </Pressable>
                <Pressable onPress={onEnd} accessibilityRole="button" accessibilityLabel="End call" hitSlop={4} style={styles.miniEnd}>
                  <Icon name="hangup" size={17} color="#FFFFFF" strokeWidth={2.2} />
                </Pressable>
              </>
            ) : null}
          </>
        )}
      </Animated.View>
    </View>
  );
}

export default function CallScreen({ call, minimized, onMinimize, onExpand }) {
  const { services } = useApp();
  const calls = services.calls;
  const [now, setNow] = useState(Date.now);
  const [speaker, setSpeaker] = useState(() => (callAudio.isSpeakerOn() || call.media === "video"));
  const [swapped, setSwapped] = useState(false);
  const [chrome, setChrome] = useState(true);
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

  const remoteUrl = call.remoteStream?.toURL?.();
  const localUrl = call.localStream?.toURL?.();
  const remoteVideo = video && live && !!remoteUrl;
  const selfVisible = video && !!localUrl && !call.cameraOff && call.state !== "ended";

  // On a live video call the controls step aside after a few seconds; a tap brings them back.
  useEffect(() => {
    if (!remoteVideo || !chrome || minimized) return undefined;
    const timer = setTimeout(() => setChrome(false), 5000);
    return () => clearTimeout(timer);
  }, [remoteVideo, chrome, minimized]);

  const status = {
    calling: "Calling…",
    ringing: call.direction === "incoming" ? (video ? "Incoming video call" : "Incoming voice call") : "Ringing…",
    connecting: "Connecting…",
    active: duration(now - (call.connectedAt || now)),
    ended: ENDED[call.reason] || "Call ended",
  }[call.state];

  const toggleSpeaker = () => {
    callAudio.setSpeaker(!speaker);
    setSpeaker(!speaker);
  };

  if (minimized && !ringingIn) {
    return (
      <MiniCall call={call} status={status} video={video} videoUrl={remoteVideo ? remoteUrl : selfVisible ? localUrl : null}
        onExpand={onExpand} onEnd={() => calls.hangUp()} onMute={() => calls.setMuted(!call.muted)} />
    );
  }

  // Video: the other person fills the screen and you sit in a small box (tap it to swap).
  const bigUrl = remoteVideo ? (swapped && selfVisible ? localUrl : remoteUrl) : selfVisible ? localUrl : null;
  const smallUrl = remoteVideo && selfVisible ? (swapped ? remoteUrl : localUrl) : null;
  const bigIsSelf = bigUrl === localUrl;
  const showChrome = !remoteVideo || chrome;
  const canMinimize = !ringingIn && call.state !== "ended";

  return (
    <View style={styles.root}>
      {bigUrl ? <RTCView streamURL={bigUrl} objectFit="cover" mirror={bigIsSelf} style={StyleSheet.absoluteFill} /> : null}
      {video && !remoteVideo ? <View style={styles.scrim} /> : null}
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setChrome(!chrome)} disabled={!remoteVideo} accessible={false} />

      <SafeAreaView style={styles.overlay} edges={["top", "bottom"]} pointerEvents="box-none">
        {showChrome ? (
          <View style={styles.topBar} pointerEvents="box-none">
            {canMinimize ? (
              <Pressable onPress={onMinimize} accessibilityRole="button" accessibilityLabel="Minimise call" hitSlop={6} style={styles.topButton}>
                <Icon name="minimize" size={22} color="#FFFFFF" strokeWidth={2.2} />
              </Pressable>
            ) : <View style={styles.topButton} />}
            <View style={styles.secure}>
              <Icon name="lock" size={12} color={colors.nightSoft} />
              <T style={styles.secureText}>End-to-end encrypted</T>
            </View>
            <View style={styles.topButton} />
          </View>
        ) : null}

        {remoteVideo ? (
          showChrome ? (
            <View style={styles.videoTitle}>
              <T weight="bold" style={{ color: "#FFFFFF", fontSize: 16 }} numberOfLines={1}>{call.peer.username}</T>
              <T style={styles.timer}>{status}</T>
            </View>
          ) : null
        ) : (
          <View style={styles.identity} pointerEvents="none">
            <View style={styles.avatarWrap}>
              <Pulse active={ringingIn || outgoingWait} size={156} />
              <Avatar name={call.peer.username} size={116} />
            </View>
            <T weight="heavy" style={styles.name} numberOfLines={1}>{call.peer.username}</T>
            <T style={styles.status} accessibilityLiveRegion="polite">{status}</T>
          </View>
        )}

        <View style={{ flex: 1 }} pointerEvents="none" />

        {ringingIn ? (
          <View style={styles.answerRow}>
            <Control icon="hangup" label="Decline" danger size={70} onPress={() => calls.decline()} />
            <Control icon={video ? "video" : "phone"} label="Accept" accept size={70} onPress={() => calls.answer()} />
          </View>
        ) : null}

        {(outgoingWait || live) && showChrome ? (
          <View style={styles.panel}>
            <Control icon="speaker" label="Speaker" active={speaker} onPress={toggleSpeaker} />
            <Control icon={call.muted ? "micOff" : "mic"} label={call.muted ? "Unmute" : "Mute"} active={call.muted} onPress={() => calls.setMuted(!call.muted)} />
            {video ? (
              <>
                <Control icon={call.cameraOff ? "videoOff" : "video"} label="Camera" active={call.cameraOff} onPress={() => calls.setCameraOff(!call.cameraOff)} />
                <Control icon="flip" label="Flip" onPress={() => calls.switchCamera()} disabled={call.cameraOff} />
              </>
            ) : null}
            <Control icon="hangup" label="End" danger onPress={() => calls.hangUp()} />
          </View>
        ) : null}
      </SafeAreaView>

      {smallUrl ? (
        <Pressable onPress={() => setSwapped(!swapped)} accessibilityRole="button" accessibilityLabel="Swap videos" style={styles.selfView}>
          <RTCView streamURL={smallUrl} objectFit="cover" mirror={smallUrl === localUrl} zOrder={1} style={StyleSheet.absoluteFill} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.night, zIndex: 50 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(11,18,54,0.55)" },
  overlay: { flex: 1, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  topButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(11,18,54,0.35)" },
  secure: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(11,18,54,0.45)" },
  secureText: { color: colors.nightSoft, fontSize: 12 },
  identity: { alignItems: "center", marginTop: 48, gap: 6 },
  avatarWrap: { width: 156, height: 156, alignItems: "center", justifyContent: "center", marginBottom: 16 },
  pulse: { position: "absolute", borderWidth: 1.5, borderColor: colors.nightDim, backgroundColor: "rgba(174,183,224,0.08)" },
  name: { color: "#FFFFFF", fontSize: 28, letterSpacing: -0.4 },
  status: { color: colors.nightSoft, fontSize: 15, textAlign: "center", fontVariant: ["tabular-nums"] },
  videoTitle: { alignSelf: "flex-start", marginTop: 12, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: "rgba(11,18,54,0.55)", maxWidth: "60%" },
  timer: { color: colors.nightSoft, fontSize: 13, fontVariant: ["tabular-nums"] },
  answerRow: { flexDirection: "row", justifyContent: "space-around", paddingBottom: 16 },
  // The control "popup": one rounded card holding every in-call action.
  panel: {
    flexDirection: "row", justifyContent: "space-evenly", alignItems: "flex-start", alignSelf: "center", width: "100%", maxWidth: 420,
    paddingVertical: 14, paddingHorizontal: 6, borderRadius: 28, backgroundColor: "rgba(23,23,26,0.72)", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)",
  },
  control: { alignItems: "center", gap: 6, width: 62 },
  controlButton: { backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  controlOn: { backgroundColor: "#FFFFFF" },
  controlDanger: { backgroundColor: colors.danger },
  controlAccept: { backgroundColor: colors.online },
  controlLabel: { color: "#FFFFFF", fontSize: 11 },
  selfView: { position: "absolute", top: 108, right: 16, width: 108, height: 156, borderRadius: 18, overflow: "hidden", borderWidth: 2, borderColor: "rgba(255,255,255,0.85)", backgroundColor: colors.ink, zIndex: 3 },
  // Minimised
  miniVoice: {
    position: "absolute", left: 0, top: 0, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, paddingRight: 10,
    borderRadius: 32, backgroundColor: colors.night, borderWidth: 1, borderColor: colors.nightDim, elevation: 8,
  },
  miniVideo: { position: "absolute", left: 0, top: 0, borderRadius: 14, overflow: "hidden", backgroundColor: colors.night, borderWidth: 2, borderColor: "#FFFFFF", elevation: 8 },
  miniVideoEmpty: { flex: 1, alignItems: "center", justifyContent: "center" },
  miniVideoBar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: "rgba(11,18,54,0.6)" },
  miniTime: { color: colors.nightSoft, fontSize: 12, fontVariant: ["tabular-nums"] },
  miniButton: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.14)" },
  miniEnd: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.danger },
  miniEndVideo: { position: "absolute", top: 6, right: 6, width: 32, height: 32, borderRadius: 16 },
});
