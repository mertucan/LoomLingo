import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import app from "../app.json";
import { Settings, TranslationResult } from "../types";
import { getHistoryItems } from "./cache";
import { getPositions } from "./positions";
import { getSettings } from "./settings";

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
