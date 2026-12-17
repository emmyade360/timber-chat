import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, Keyboard, PanResponder, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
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
  unreachable: "Not reachable right now",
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

/** Whether Android's "remove animations" setting is on. */
function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (active) setReduce(on); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { active = false; sub.remove(); };
  }, []);
  return reduce;
}

const ENTER_MS = 280;
const LEAVE_MS = 200;

/**
 * Animates a call view in when it mounts and out on request. Video is drawn on
 * separate Android surfaces that don't fade with the view, so `settled` says
 * when it's safe to show them.
 */
function useEntrance(reduce) {
  const [progress] = useState(() => new Animated.Value(0));
  const [phase, setPhase] = useState("entering"); // entering | settled | leaving
  const leaving = useRef(false);
  useEffect(() => {
    if (reduce) {
      progress.setValue(1);
      return undefined;
    }
    const animation = Animated.timing(progress, { toValue: 1, duration: ENTER_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start(({ finished }) => { if (finished) setPhase((p) => (p === "entering" ? "settled" : p)); });
    return () => animation.stop();
  }, [progress, reduce]);
  const leave = (done) => {
    if (leaving.current) return;
    leaving.current = true;
    setPhase("leaving");
    if (reduce) {
      done();
      return;
    }
    Animated.timing(progress, { toValue: 0, duration: LEAVE_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => done());
  };
  const settled = phase === "settled" || (reduce && phase !== "leaving");
  return { progress, settled, leave };
}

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
function MiniCall({ call, status, video, videoUrl, onExpand, onEnd, onMute, reduce, closing, onClosed }) {
  const { width, height } = useWindowDimensions();
  const { progress, settled, leave } = useEntrance(reduce);
  useEffect(() => {
    if (closing) leave(onClosed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);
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
          leave(onExpand);
          return;
        }
        const x = start.x + g.dx + size.width / 2 < width / 2 ? EDGE : width - size.width - EDGE;
        const y = Math.min(Math.max(start.y + g.dy, top), Math.max(top, bottom));
        Animated.spring(position, { toValue: { x, y }, friction: 7, useNativeDriver: false }).start();
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, size.width, width, top, bottom, onExpand]);

  const ended = call.state === "ended";
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* Dragging moves the outer view (JS-driven); the inner one fades and scales (native-driven). */}
      <Animated.View {...responder.panHandlers} accessibilityRole="button" accessibilityLabel={`Call with ${call.peer.username}, ${status}. Tap to open`}
        style={[styles.miniDrag, size, { transform: position.getTranslateTransform() }]}>
        <Animated.View style={[video ? styles.miniVideo : styles.miniVoice, {
          opacity: progress,
          transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }],
        }]}>
        {video ? (
          <>
            {videoUrl && !ended && settled ? <RTCView streamURL={videoUrl} objectFit="cover" zOrder={1} style={StyleSheet.absoluteFill} /> : (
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
      </Animated.View>
    </View>
  );
}

export default function CallScreen({ call, minimized, onMinimize, onExpand, minimizeSignal = 0 }) {
  const { services } = useApp();
  const calls = services.calls;
  const [now, setNow] = useState(Date.now);
  const speaker = !!call.speaker;
  const [swapped, setSwapped] = useState(false);
  const [chrome, setChrome] = useState(true);
  // Set a moment after the call ends: the view fades out, then the call is dismissed.
  const [closing, setClosing] = useState(false);
  const ringingIn = call.direction === "incoming" && call.state === "ringing";
  const outgoingWait = call.direction === "outgoing" && (call.state === "calling" || call.state === "ringing");
  const live = call.state === "connecting" || call.state === "active";
  const video = call.media === "video";
  const reduce = useReduceMotion();
  const showMini = minimized && !ringingIn;

  // A call takes the screen: put the keyboard away.
  useEffect(() => {
    Keyboard.dismiss();
  }, []);

  // Keep a persistent Android notification with End, Mute and Speaker controls.
  // Updating the notification must not cancel it first: the native action may
  // have launched this activity while JS is still starting, and a cancel/repost
  // gap makes the controls vanish from the shade.
  useEffect(() => {
    const ongoing = !ringingIn && call.state !== "ended";
    if (ongoing) incomingCall.showOngoingCallNotification(call.id, call.peer.username, call.media, call.muted, call.speaker);
    else incomingCall.cancelOngoingCallNotification(call.id);
  }, [call.id, call.peer.username, call.media, call.muted, call.speaker, call.state, ringingIn]);

  useEffect(() => () => incomingCall.cancelOngoingCallNotification(call.id), [call.id]);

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
    const timer = setTimeout(() => setClosing(true), call.reason === "no-permission" ? 4500 : 1800);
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
    calls.setSpeaker(!speaker);
    callAudio.setSpeaker(!speaker);
  };

  if (showMini) {
    return (
      <MiniCall key="mini" call={call} status={status} video={video} videoUrl={remoteVideo ? remoteUrl : selfVisible ? localUrl : null}
        reduce={reduce} closing={closing} onClosed={() => calls.dismiss()}
        onExpand={onExpand} onEnd={() => calls.hangUp()} onMute={() => calls.setMuted(!call.muted)} />
    );
  }
  return (
    <FullCall key="full" call={call} status={status} video={video} reduce={reduce} closing={closing} onClosed={() => calls.dismiss()}
      ringingIn={ringingIn} outgoingWait={outgoingWait} live={live} remoteVideo={remoteVideo} remoteUrl={remoteUrl} localUrl={localUrl}
      selfVisible={selfVisible} speaker={speaker} onSpeaker={toggleSpeaker} chrome={chrome} setChrome={setChrome}
      swapped={swapped} setSwapped={setSwapped} onMinimize={onMinimize} minimizeSignal={minimizeSignal} calls={calls} />
  );
}

/** The call on the whole screen: who, how long, and every control in one card. */
function FullCall({
  call, status, video, reduce, closing, onClosed, ringingIn, outgoingWait, live, remoteVideo, remoteUrl, localUrl, selfVisible,
  speaker, onSpeaker, chrome, setChrome, swapped, setSwapped, onMinimize, minimizeSignal, calls,
}) {
  const { progress, settled, leave } = useEntrance(reduce);
  useEffect(() => {
    if (closing) leave(onClosed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);
  // The phone's Back button minimises with the same animation as the button.
  const firstSignal = useRef(minimizeSignal);
  useEffect(() => {
    if (minimizeSignal !== firstSignal.current) leave(onMinimize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minimizeSignal]);
  const toggleSpeaker = onSpeaker;

  // Video: the other person fills the screen and you sit in a small box (tap it to swap).
  const bigUrl = remoteVideo ? (swapped && selfVisible ? localUrl : remoteUrl) : selfVisible ? localUrl : null;
  const smallUrl = remoteVideo && selfVisible ? (swapped ? remoteUrl : localUrl) : null;
  const bigIsSelf = bigUrl === localUrl;
  const showChrome = !remoteVideo || chrome;
  const canMinimize = !ringingIn && call.state !== "ended";
  const rise = progress.interpolate({ inputRange: [0, 1], outputRange: [56, 0] });

  return (
    <Animated.View style={[styles.root, { opacity: progress, transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }]}>
      <StatusBar style="light" />
      {bigUrl && settled ? <RTCView streamURL={bigUrl} objectFit="cover" mirror={bigIsSelf} style={StyleSheet.absoluteFill} /> : null}
      {video && !remoteVideo ? <View style={styles.scrim} /> : null}
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setChrome(!chrome)} disabled={!remoteVideo} accessible={false} />

      <SafeAreaView style={styles.overlay} edges={["top", "bottom"]} pointerEvents="box-none">
        {showChrome ? (
          <View style={styles.topBar} pointerEvents="box-none">
            {canMinimize ? (
              <Pressable onPress={() => leave(onMinimize)} accessibilityRole="button" accessibilityLabel="Minimise call" hitSlop={6} style={styles.topButton}>
                <Icon name="minimize" size={22} color="#FFFFFF" strokeWidth={2.2} />
              </Pressable>
            ) : <View style={styles.topSpacer} />}
            <View style={styles.secure}>
              <Icon name="lock" size={12} color={colors.nightSoft} />
              <T style={styles.secureText}>End-to-end encrypted</T>
            </View>
            <View style={styles.topSpacer} />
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
          <Animated.View style={[styles.answerRow, { transform: [{ translateY: rise }] }]}>
            <Control icon="hangup" label="Decline" danger size={70} onPress={() => calls.decline()} />
            <Control icon={video ? "video" : "phone"} label="Accept" accept size={70} onPress={() => calls.answer()} />
          </Animated.View>
        ) : null}

        {(outgoingWait || live) && showChrome ? (
          <Animated.View style={[styles.panel, { transform: [{ translateY: rise }] }]}>
            <Control icon="speaker" label="Speaker" active={speaker} onPress={toggleSpeaker} />
            <Control icon={call.muted ? "micOff" : "mic"} label={call.muted ? "Unmute" : "Mute"} active={call.muted} onPress={() => calls.setMuted(!call.muted)} />
            {video ? (
              <>
                <Control icon={call.cameraOff ? "videoOff" : "video"} label="Camera" active={call.cameraOff} onPress={() => calls.setCameraOff(!call.cameraOff)} />
                <Control icon="flip" label="Flip" onPress={() => calls.switchCamera()} disabled={call.cameraOff} />
              </>
            ) : null}
            <Control icon="hangup" label="End" danger onPress={() => calls.hangUp()} />
          </Animated.View>
        ) : null}
      </SafeAreaView>

      {smallUrl && settled ? (
        <Pressable onPress={() => setSwapped(!swapped)} accessibilityRole="button" accessibilityLabel="Swap videos" style={styles.selfView}>
          <RTCView streamURL={smallUrl} objectFit="cover" mirror={smallUrl === localUrl} zOrder={1} style={styles.selfVideo} />
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFill, backgroundColor: colors.night, zIndex: 50 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(11,18,54,0.55)" },
  overlay: { flex: 1, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  topSpacer: { width: 44, height: 44 },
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
  // Android draws video on its own surface, which ignores rounded clipping, so the
  // video sits inside the frame (selfVideo) and the corners stay small.
  selfView: { position: "absolute", top: 108, right: 16, width: 108, height: 156, borderRadius: 6, borderWidth: 2, borderColor: "#FFFFFF", backgroundColor: colors.ink, zIndex: 3 },
  selfVideo: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  // Minimised
  miniDrag: { position: "absolute", left: 0, top: 0 },
  miniVoice: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, paddingRight: 10,
    borderRadius: 32, backgroundColor: colors.night, borderWidth: 1, borderColor: colors.nightDim, elevation: 8,
  },
  miniVideo: { flex: 1, borderRadius: 14, overflow: "hidden", backgroundColor: colors.night, borderWidth: 2, borderColor: "#FFFFFF", elevation: 8 },
  miniVideoEmpty: { flex: 1, alignItems: "center", justifyContent: "center" },
  miniVideoBar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: "rgba(11,18,54,0.6)" },
  miniTime: { color: colors.nightSoft, fontSize: 12, fontVariant: ["tabular-nums"] },
  miniButton: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.14)" },
  miniEnd: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.danger },
  miniEndVideo: { position: "absolute", top: 6, right: 6, width: 32, height: 32, borderRadius: 16 },
});
