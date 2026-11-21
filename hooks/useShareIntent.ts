import { useEffect, useRef } from "react";
import { AppState } from "react-native";

type SharingModule = typeof import("expo-sharing");
/** What another app shared with Loom Lingo: a YouTube link (text), a video file, or a backup file. */
export type Shared = { kind: "text"; text: string } | { kind: "video"; uri: string; mimeType?: string } | { kind: "backup"; uri: string };

type Payload = { value: string; shareType?: string; mimeType?: string };
/** A video wins over its caption text (WhatsApp sends both). */
export function classifyShare(payloads: Payload[]): Shared | null {
  const video = payloads.find(p => p.mimeType?.startsWith("video/") || p.shareType === "video");
  if (video?.value) return { kind: "video", uri: video.value, mimeType: video.mimeType };
  const backup = payloads.find(p => p.mimeType === "application/json" || /\.json$/i.test(p.value));
  if (backup?.value) return { kind: "backup", uri: backup.value };
  const text = payloads.find(p => p.value && (p.shareType === "text" || p.shareType === "url" || p.mimeType?.startsWith("text/") || !p.mimeType));
  return text ? { kind: "text", text: text.value } : null;
}

/**
 * Android receive-share support supplied by Expo Sharing (requires the APK;
 * Expo Go has no receive-share activity). Shares are read on start and each
 * time the app comes back to the foreground, then cleared so each is handled
 * only once.
 */
export function useShareIntent(onShare: (shared: Shared) => void): void {
  const handler = useRef(onShare); handler.current = onShare;
  useEffect(() => {
    let sharing: SharingModule | null = null; let alive = true;
    const check = () => {
      try {
        const shared = classifyShare(sharing?.getSharedPayloads() ?? []);
        if (shared) { sharing?.clearSharedPayloads(); handler.current(shared); }
      } catch { /* Sharing is optional; normal paste keeps working. */ }
    };
    // Loaded lazily so a missing native module cannot crash the app at start.
    import("expo-sharing").then(module => { if (alive) { sharing = module; check(); } }).catch(() => undefined);
    const subscription = AppState.addEventListener("change", state => { if (state === "active") check(); });
    return () => { alive = false; subscription.remove(); };
  }, []);
}
