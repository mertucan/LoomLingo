import { createVideoPlayer } from "expo-video";
import * as FileSystem from "expo-file-system/legacy";
import * as VideoThumbnails from "expo-video-thumbnails";
import { UserFacingError } from "../types";

/**
 * Videos from the phone (shared from WhatsApp or picked from the gallery).
 * - The file is copied into the app's own storage, so it stays playable even
 *   when WhatsApp or the gallery deletes its copy; deleting the video from
 *   History deletes the copy.
 * - For translation it is uploaded to the Gemini Files API (free; Google deletes
 *   it after 48 hours) and then read like a YouTube video, in sections.
 * Tested with a 20 MB, 3.5-minute video: upload 14 s, processing 7 s.
 */
const FOLDER = `${FileSystem.documentDirectory}videos/`;
const UPLOAD_START = "https://generativelanguage.googleapis.com/upload/v1beta/files";
const FILES = "https://generativelanguage.googleapis.com/v1beta/";
/** Above this the user is asked first: the upload uses mobile data and takes a while. */
export const LARGE_VIDEO_BYTES = 50 * 1024 * 1024;

export type LocalVideo = { id: string; fileUri: string; thumbnailUri?: string; mimeType: string; lengthSeconds: number | null; sizeBytes: number; title: string };

const hash = (text: string) => { let h = 0; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const extensionOf = (name: string, mimeType: string) => name.match(/\.(\w{2,4})$/)?.[1]?.toLowerCase() ?? (mimeType.split("/")[1] === "quicktime" ? "mov" : "mp4");

/** Video length from the file itself, via a short-lived player; null when it cannot be read in time. */
async function readDuration(uri: string): Promise<number | null> {
  const player = createVideoPlayer({ uri });
  try {
    if (player.status !== "readyToPlay") {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout")), 10_000);
        const sub = player.addListener("statusChange", ({ status }) => {
          if (status === "readyToPlay" || status === "error") { clearTimeout(timer); sub.remove(); if (status === "readyToPlay") resolve(); else reject(new Error("unreadable")); }
        });
      });
    }
    return player.duration > 0 ? player.duration : null;
  } catch { return null; } finally { player.release(); }
}

/**
 * Copies a shared or picked video into the app. `sourceUri` may be a content://
 * URI from another app. The id comes from the file's size and name, so sharing
 * the same video twice finds the earlier translation.
 */
export async function importVideo(sourceUri: string, options: { name?: string | null; mimeType?: string | null; lengthSeconds?: number | null } = {}): Promise<LocalVideo> {
  await FileSystem.makeDirectoryAsync(FOLDER, { intermediates: true }).catch(() => undefined);
  const mimeType = options.mimeType?.startsWith("video/") ? options.mimeType : "video/mp4";
  const name = options.name?.trim() || "";
  const temp = `${FOLDER}incoming-${Date.now()}.${extensionOf(name, mimeType)}`;
  try { await FileSystem.copyAsync({ from: sourceUri, to: temp }); }
  catch { throw new UserFacingError("Video telefona kaydedilemedi. Telefonda yer olduğundan emin olun.", "other"); }
  const info = await FileSystem.getInfoAsync(temp);
  const sizeBytes = info.exists && !info.isDirectory ? info.size : 0;
  const id = `file-${hash(`${sizeBytes}|${name}`)}${sizeBytes.toString(36)}`;
  const fileUri = `${FOLDER}${id}.${extensionOf(name, mimeType)}`;
  if ((await FileSystem.getInfoAsync(fileUri)).exists) await FileSystem.deleteAsync(temp, { idempotent: true });
  else await FileSystem.moveAsync({ from: temp, to: fileUri });
  const lengthSeconds = options.lengthSeconds ?? await readDuration(fileUri);
  let thumbnailUri: string | undefined;
  try {
    const thumb = await VideoThumbnails.getThumbnailAsync(fileUri, { time: Math.min(3000, (lengthSeconds ?? 0) * 500) });
    thumbnailUri = `${FOLDER}${id}.jpg`;
    await FileSystem.moveAsync({ from: thumb.uri, to: thumbnailUri });
  } catch { thumbnailUri = undefined; }
  const date = new Date().toLocaleDateString("tr-TR");
  const title = name.replace(/\.\w{2,4}$/, "").replace(/[_-]+/g, " ").trim();
  return { id, fileUri, thumbnailUri, mimeType, lengthSeconds, sizeBytes, title: title && !/^(VID|video|IMG)?\s*\d/i.test(title) ? title : `Telefondaki video (${date})` };
}

/** Uploads the video to Gemini and waits until Google has processed it. Returns the file's URI for requests. */
export async function uploadToGemini(apiKey: string, video: LocalVideo, onProgress: (message: string) => void): Promise<string> {
  onProgress("Video yükleniyor…");
  let uploadUrl: string | null = null;
  try {
    const start = await fetch(UPLOAD_START, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(video.sizeBytes), "X-Goog-Upload-Header-Content-Type": video.mimeType, "content-type": "application/json" },
      body: JSON.stringify({ file: { display_name: video.id } }),
    });
    uploadUrl = start.headers.get("x-goog-upload-url");
  } catch { throw new UserFacingError("İnternet bağlantısı yok.", "network"); }
  if (!uploadUrl) throw new UserFacingError("Video yüklenemedi. Biraz sonra tekrar deneyin.", "other");

  const task = FileSystem.createUploadTask(uploadUrl, video.fileUri, {
    httpMethod: "POST", uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
  }, p => { if (p.totalBytesExpectedToSend > 0) onProgress(`Video yükleniyor… %${Math.floor(100 * p.totalBytesSent / p.totalBytesExpectedToSend)}`); });
  const result = await task.uploadAsync().catch(() => null);
  if (!result || result.status !== 200) throw new UserFacingError("Video yüklenemedi. İnternet bağlantısını kontrol edip tekrar deneyin.", "network");
  let file = (JSON.parse(result.body) as { file: { name: string; uri: string; state: string } }).file;

  onProgress("Video hazırlanıyor…");
  for (let tries = 0; file.state === "PROCESSING" && tries < 100; tries++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    file = await (await fetch(`${FILES}${file.name}`, { headers: { "x-goog-api-key": apiKey } })).json() as typeof file;
  }
  if (file.state !== "ACTIVE") throw new UserFacingError("Bu video işlenemedi. Video bozuk ya da desteklenmeyen biçimde olabilir.", "video");
  return file.uri;
}

export async function deleteLocalVideo(fileUri?: string, thumbnailUri?: string): Promise<void> {
  for (const uri of [fileUri, thumbnailUri]) if (uri) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}
