import { useRef, useState } from "react";
import { GestureResponderEvent, LayoutChangeEvent, StyleSheet, Text, View } from "react-native";
import { colors, font } from "./theme";

type Props = { position: number; duration: number; onSeek: (seconds: number) => void };

export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/**
 * A thin bar under the video, in place of the player's own controls: it shows
 * how far the video is, and a tap or a drag on it moves the video there. The
 * touch area is much taller than the bar, so it is easy to hit.
 */
export function SeekBar({ position, duration, onSeek }: Props) {
  const width = useRef(1); const [dragging, setDragging] = useState<number | null>(null);
  const at = (event: GestureResponderEvent) => Math.min(1, Math.max(0, event.nativeEvent.locationX / width.current)) * duration;
  const shown = dragging ?? position;
  const fraction = duration > 0 ? Math.min(1, shown / duration) : 0;
  const onLayout = (event: LayoutChangeEvent) => { width.current = Math.max(1, event.nativeEvent.layout.width); };
  return <View style={styles.root}>
    <View style={styles.touch} onLayout={onLayout}
      onStartShouldSetResponder={() => duration > 0} onMoveShouldSetResponder={() => duration > 0}
      // Keep the drag even if the finger slides up or down a little (the page scrolls otherwise).
      onResponderTerminationRequest={() => false}
      onResponderGrant={event => setDragging(at(event))} onResponderMove={event => setDragging(at(event))}
      onResponderRelease={event => { onSeek(at(event)); setDragging(null); }} onResponderTerminate={() => setDragging(null)}
      accessibilityRole="adjustable" accessibilityLabel="Videonun yeri" accessibilityValue={{ text: `${clock(shown)} / ${clock(duration)}` }}>
      <View style={styles.track} pointerEvents="none">
        <View style={[styles.fill, { width: `${fraction * 100}%` }]} />
      </View>
      <View style={[styles.knob, { left: `${fraction * 100}%` }, dragging !== null && styles.knobBig]} pointerEvents="none" />
    </View>
    <View style={styles.times}>
      <Text style={styles.time}>{clock(shown)}</Text>
      <Text style={styles.time}>{duration > 0 ? clock(duration) : ""}</Text>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  root: { backgroundColor: colors.subtitleBackground, paddingHorizontal: 16, paddingBottom: 4 },
  touch: { height: 34, justifyContent: "center" },
  track: { height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.25)", overflow: "hidden" },
  fill: { height: 6, backgroundColor: "#F87171" },
  knob: { position: "absolute", width: 18, height: 18, marginLeft: -9, borderRadius: 9, backgroundColor: "#fff" },
  knobBig: { width: 26, height: 26, marginLeft: -13, borderRadius: 13 },
  times: { flexDirection: "row", justifyContent: "space-between", marginTop: -4 },
  time: { color: "#CBD5E1", fontSize: font.caption, fontWeight: "600" },
});
