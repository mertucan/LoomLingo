import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { forwardRef, useEffect, useImperativeHandle } from "react";
import { StyleSheet } from "react-native";
import { VideoStatus, YoutubeVideoHandle } from "./YoutubeVideo";

type Props = { uri: string; width: number; height: number; muted: boolean; startSeconds?: number; onStatus: (status: VideoStatus) => void; onError: () => void };

/**
 * Plays a video saved on the phone with the native player, without its own
 * buttons (the watch screen has a tap layer and a seek bar). It takes the same
 * commands and reports the same status as YoutubeVideo, so the watch screen,
 * the voice sync and resume work unchanged.
 */
export const LocalVideo = forwardRef<YoutubeVideoHandle, Props>(function LocalVideo({ uri, width, height, muted, startSeconds = 0, onStatus, onError }, ref) {
  const player = useVideoPlayer({ uri }, p => {
    p.timeUpdateEventInterval = 0.25; p.muted = muted;
    if (startSeconds > 0) p.currentTime = startSeconds;
  });
  useImperativeHandle(ref, () => ({
    play: () => player.play(), pause: () => player.pause(),
    seekTo: seconds => { player.currentTime = Math.max(0, seconds); },
    setMuted: on => { player.muted = on; }, setRate: rate => { player.playbackRate = rate; },
  }), [player]);

  const { status } = useEvent(player, "statusChange", { status: player.status });
  useEffect(() => { if (status === "error") onError(); }, [status, onError]);
  useEffect(() => {
    const report = (ended = false) => onStatus({ time: player.currentTime, paused: !player.playing, ended, ad: false, duration: player.duration });
    const subscriptions = [
      player.addListener("timeUpdate", () => report()),
      player.addListener("playingChange", () => report()),
      player.addListener("playToEnd", () => report(true)),
    ];
    return () => subscriptions.forEach(s => s.remove());
  }, [player, onStatus]);

  return <VideoView player={player} style={[styles.video, { width, height }]} nativeControls={false} contentFit="contain" fullscreenOptions={{ enable: false }} allowsPictureInPicture={false} />;
});
const styles = StyleSheet.create({ video: { backgroundColor: "#000" } });
