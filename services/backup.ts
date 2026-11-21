import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { Alert } from "react-native";
import app from "../app.json";
import { Settings, TranslationResult } from "../types";
import { getHistoryItems, saveCached } from "./cache";
import { logEvent } from "./log";
import { getPositions, savePosition } from "./positions";
import { getSettings, saveSettings } from "./settings";

/**
 * "Geçmişi Yedekle": every translated video, where each was left, the glossary
 * and the settings in one JSON file, handed to the share sheet so it can be
 * sent on WhatsApp or saved to Drive. Installing a new APK over the old one
 * keeps all of this anyway; the file is for uninstalling, resetting or
 * changing phones.
 */
export type Backup = { app: "loom-lingo"; version: 1; release: string; createdAt: string; settings: Settings; positions: Record<string, number>; videos: TranslationResult[] };

export async function makeBackup(): Promise<Backup> {
  const [videos, positions, settings] = await Promise.all([getHistoryItems(), getPositions(), getSettings()]);
  return { app: "loom-lingo", version: 1, release: app.expo.extra.release, createdAt: new Date().toISOString(), settings, positions, videos };
}

/** Writes the backup and opens the share sheet. Returns the number of videos saved. */
export async function shareBackup(): Promise<number> {
  const backup = await makeBackup();
  const uri = `${FileSystem.cacheDirectory}LoomLingo-yedek-${backup.createdAt.slice(0, 10)}.json`;
  await FileSystem.writeAsStringAsync(uri, JSON.stringify(backup));
  await Sharing.shareAsync(uri, { mimeType: "application/json", dialogTitle: "Yedeği kaydet ya da gönder" });
  return backup.videos.length;
}

/**
 * What a restore adds: videos the phone does not have yet (nothing is
 * overwritten or deleted), the furthest position for each video, and glossary
 * terms that are missing. Voice and other settings on the phone are kept.
 */
export function mergeBackup(current: { videoIds: string[]; positions: Record<string, number>; glossary: Settings["glossary"] }, backup: Backup) {
  const have = new Set(current.videoIds);
  const videos = backup.videos.filter(v => v.videoId && !have.has(v.videoId));
  const positions = { ...current.positions };
  for (const [id, seconds] of Object.entries(backup.positions ?? {})) positions[id] = Math.max(positions[id] ?? 0, seconds);
  const known = new Set(current.glossary.map(t => `${t.source.toLowerCase()}=${t.turkish.toLowerCase()}`));
  const glossary = [...current.glossary, ...(backup.settings?.glossary ?? []).filter(t => !known.has(`${t.source.toLowerCase()}=${t.turkish.toLowerCase()}`))];
  return { videos, positions, glossary };
}

export function parseBackup(text: string): Backup | null {
  try {
    const data = JSON.parse(text) as Partial<Backup>;
    return data.app === "loom-lingo" && Array.isArray(data.videos) ? data as Backup : null;
  } catch { return null; }
}

/** Restores a backup file (a file:// or content:// URI). Returns how many videos were added. */
export async function restoreBackup(uri: string): Promise<number> {
  const local = `${FileSystem.cacheDirectory}restore-${Date.now()}.json`;
  await FileSystem.copyAsync({ from: uri, to: local });
  const backup = parseBackup(await FileSystem.readAsStringAsync(local));
  await FileSystem.deleteAsync(local, { idempotent: true });
  if (!backup) throw new Error("not a Loom Lingo backup");
  const [history, positions, settings] = await Promise.all([getHistoryItems(), getPositions(), getSettings()]);
  const merged = mergeBackup({ videoIds: history.map(v => v.videoId), positions, glossary: settings.glossary }, backup);
  // Oldest first, so the newest restored video ends up on top of History.
  for (const video of [...merged.videos].reverse()) await saveCached(video);
  for (const [id, seconds] of Object.entries(merged.positions)) if (seconds !== positions[id]) await savePosition(id, seconds);
  if (merged.glossary.length !== settings.glossary.length) await saveSettings({ ...settings, glossary: merged.glossary });
  return merged.videos.length;
}

/** Asks first, restores, then says how it went. Used for a backup shared from another app and from Settings. */
export function askToRestore(uri: string, onDone?: () => void): void {
  Alert.alert("Yedek geri yüklensin mi?", "Yedekteki videolar Geçmiş'e eklenir. Telefondaki hiçbir şey silinmez.", [
    { text: "Vazgeç", style: "cancel" },
    { text: "Geri Yükle", onPress: () => void restoreBackup(uri)
      .then(count => { Alert.alert("Geri yüklendi", count ? `${count} video Geçmiş'e eklendi.` : "Yedekteki videoların hepsi zaten telefonda."); onDone?.(); })
      .catch(error => { logEvent(`Geri yükleme: ${error instanceof Error ? error.message : String(error)}`); Alert.alert("Geri yüklenemedi", "Bu dosya bir Loom Lingo yedeği değil ya da bozuk."); }) },
  ]);
}
