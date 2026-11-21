jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("expo-updates", () => ({}));
jest.mock("expo-video", () => ({}));
jest.mock("expo-video-thumbnails", () => ({}));
import { classifyShare } from "../hooks/useShareIntent";
import { Backup, mergeBackup, parseBackup } from "../services/backup";

test("a video shared from WhatsApp wins over its caption text", () => {
  expect(classifyShare([{ value: "Bak bu videoya", shareType: "text", mimeType: "text/plain" }, { value: "content://wa/video.mp4", shareType: "video", mimeType: "video/mp4" }]))
    .toEqual({ kind: "video", uri: "content://wa/video.mp4", mimeType: "video/mp4" });
});
test("a YouTube link and a backup file are told apart", () => {
  expect(classifyShare([{ value: "https://youtu.be/dQw4w9WgXcQ", shareType: "url", mimeType: "text/plain" }])).toEqual({ kind: "text", text: "https://youtu.be/dQw4w9WgXcQ" });
  expect(classifyShare([{ value: "content://drive/LoomLingo-yedek.json", shareType: "file", mimeType: "application/octet-stream" }])).toEqual({ kind: "backup", uri: "content://drive/LoomLingo-yedek.json" });
  expect(classifyShare([])).toBeNull();
});

const video = (videoId: string) => ({ videoId, url: "", title: videoId, sourceLanguage: "Hintçe", paragraphs: [], createdAt: "", method: "captions" as const });
const backup = (partial: Partial<Backup>): Backup => ({ app: "loom-lingo", version: 1, release: "1.2.0", createdAt: "", settings: { fontScale: 1, theme: "light", showTimestamps: true, glossary: [], voice: "device", speechRate: 0.95, dubbing: true }, positions: {}, videos: [], ...partial });
test("restoring adds only missing videos and keeps the furthest position", () => {
  const merged = mergeBackup({ videoIds: ["a"], positions: { a: 100, b: 5 }, glossary: [{ id: "1", source: "bobbin", turkish: "masura" }] },
    backup({ videos: [video("a"), video("b")], positions: { a: 40, b: 60 }, settings: { ...backup({}).settings, glossary: [{ id: "9", source: "Bobbin", turkish: "Masura" }, { id: "8", source: "looper", turkish: "lüper" }] } }));
  expect(merged.videos.map(v => v.videoId)).toEqual(["b"]);
  expect(merged.positions).toEqual({ a: 100, b: 60 });
  expect(merged.glossary.map(t => t.source)).toEqual(["bobbin", "looper"]);
});
test("only Loom Lingo backups are accepted", () => {
  expect(parseBackup(JSON.stringify(backup({})))).not.toBeNull();
  expect(parseBackup("{\"hello\":1}")).toBeNull();
  expect(parseBackup("not json")).toBeNull();
});
