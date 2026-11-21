import { Cue, CueKind, UserFacingError } from "../types";
import { normalizeCues, parseTimestamp, splitLongCues } from "../utils/cues";
import { planVideoSegments } from "../utils/textChunks";
import { GeminiOptions, generateJson, Part } from "./gemini";

/**
 * Gemini "video understanding" with a YouTube URL as input (checked October
 * 2026, https://ai.google.dev/gemini-api/docs/video-understanding):
 * - Only public videos work; private and unlisted videos are rejected.
 * - Free tier: at most 8 hours of YouTube video per day in total.
 * - Gemini listens to the audio and sees about one frame per second.
 * - `video_metadata` start/end offsets process only part of a video, which is
 *   how long videos are split into sections here.
 * Besides speech, Gemini also reads text shown on screen (instructions added to
 * the video), so videos with only music and written steps can be translated.
 * Tested on such a video (3.5 minutes, 21 written steps): all steps found with
 * their times at the default media resolution; high resolution cost three
 * times the tokens without finding more.
 */
type VideoCue = Omit<Cue, "start" | "end"> & { start: string; end: string; kind: CueKind };
type VideoAnswer = { sourceLanguage: string; title?: string; cues: VideoCue[] };
const cueProperties = { kind: { type: "string", enum: ["speech", "screen"] }, start: { type: "string" }, end: { type: "string" }, original: { type: "string" }, turkish: { type: "string" }, spoken: { type: "string" } };
const SCHEMA = {
  type: "object",
  properties: { sourceLanguage: { type: "string" }, title: { type: "string" }, cues: { type: "array", items: { type: "object", properties: cueProperties, required: ["kind", "start", "end", "original", "turkish"] } } },
  required: ["sourceLanguage", "cues"],
};

const TIMES = `- start, end: konuşmanın ya da yazının ekranda göründüğü zaman aralığı, videonun başından itibaren MM:SS biçiminde (ör. "01:05" = 1 dakika 5 saniye; bir saati aşan videoda H:MM:SS). Zamanları olabildiğince tam denk getir.`;
const SCREEN_RULES = `Ekran yazılarında öncelik, videoya eklenmiş açıklama ve talimat yazılarındadır. Makine ya da bilgisayar ekranındaki menü ve buton yazılarını tek başına satır yapma; bir talimat bir butondan söz ediyorsa adını tırnak içinde orijinal haliyle bırak, yanına parantezle Türkçesini yaz (ör. "Manual Test" (Elle Test) butonuna basın). Logo, marka, filigran, kanal adı ve "abone ol" gibi yazıları atla. Yazı ekranda kaldığı sürece aynı satırı tekrar etme.`;

const PROMPT = `Videoyu dinle ve izle; altyazı satırları oluştur. İki tür satır var:
- kind "speech": videodaki konuşma. Her satır tek bir cümle ya da cümle parçası olsun ve en fazla 8 saniye sürsün; uzun cümleleri böl.
- kind "screen": videoda yazılı olarak verilen bilgi. ${SCREEN_RULES}
Her satır için:
${TIMES}
- original: orijinal dildeki metin.
- turkish: doğal ve eksiksiz Türkçe çevirisi.
- spoken: turkish metni satırın süresinde rahatça okunamayacak kadar uzunsa (saniye başına 14 karakterden fazla) doldur; aynı anlamı veren, sesli okunacak kısa Türkçe sürüm. Teknik terimleri ve sayıları koru. Kısaysa boş bırak.
Konuşmayı ve yazıları özetleme ya da kısaltma: her birini sırasıyla ve eksiksiz ver; tekrarlar ve "bakın", "tamam mı" gibi sözler de dahil. Konuşmanın zaten söylediği bir yazıyı (konuşmanın ekrandaki altyazısı gibi) ayrıca ekleme. Müzik için satır yazma.
title: videonun konusunu anlatan, en fazla 8 kelimelik Türkçe başlık.
Ne konuşma ne de yazı varsa cues boş olsun.`;

const SCREEN_ONLY_PROMPT = `Bu videonun konuşması ayrıca çevrildi. Sen yalnızca ekranda yazılı olarak verilen bilgiyi bul (kind hep "screen"). ${SCREEN_RULES}
Konuşmanın ekrandaki altyazısını (söylenen sözlerin yazıya dökülmüş halini) atla; yalnızca konuşmada söylenmeyen ek bilgileri ver. Her satır için:
${TIMES}
- original: yazının orijinal hali.
- turkish: doğal ve eksiksiz Türkçe çevirisi.
Böyle bir yazı yoksa cues boş olsun.`;

const mmss = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** `url` is a YouTube link or an uploaded file's URI (then with its `mimeType`). */
async function readVideo(options: GeminiOptions, url: string, lengthSeconds: number | null, prompt: string, sectionSeconds: number, onSection: (index: number, count: number) => void, mimeType?: string): Promise<{ sourceLanguage: string; title?: string; cues: Cue[] }> {
  const segments = planVideoSegments(lengthSeconds, sectionSeconds, sectionSeconds + 60) ?? [null];
  const valid = (value: VideoAnswer) => Array.isArray(value.cues);
  const cues: Cue[] = []; let sourceLanguage = ""; let title: string | undefined;
  for (const [index, segment] of segments.entries()) {
    onSection(index, segments.length);
    const video: Part = { file_data: { file_uri: url, ...(mimeType ? { mime_type: mimeType } : {}) }, ...(segment ? { video_metadata: { start_offset: `${segment.startSeconds}s`, end_offset: `${segment.endSeconds}s` } } : {}) };
    const text = segment ? `${prompt}\nYalnızca ${mmss(segment.startSeconds)} ile ${mmss(segment.endSeconds)} arasını işle; zamanlar yine videonun başından itibaren olsun.` : prompt;
    const answer = await generateJson<VideoAnswer>(options, [video, { text }], SCHEMA, valid);
    cues.push(...answer.cues.map(c => ({ ...c, kind: c.kind === "screen" ? "screen" as const : "speech" as const, start: parseTimestamp(c.start), end: parseTimestamp(c.end), spoken: c.spoken?.trim() || undefined }))
      .filter(c => Number.isFinite(c.start) && c.turkish.trim() && (!lengthSeconds || c.start < lengthSeconds + 2)));
    sourceLanguage ||= answer.sourceLanguage; title ||= answer.title?.trim() || undefined;
  }
  return { sourceLanguage, title, cues: splitLongCues(normalizeCues(cues, lengthSeconds)) };
}

/** Speech and on-screen text, for videos without usable captions. Sections of about 3 minutes (see planVideoSegments). */
export async function translateYoutubeVideo(options: GeminiOptions, url: string, lengthSeconds: number | null, onProgress: (message: string) => void, mimeType?: string): Promise<{ sourceLanguage: string; title?: string; cues: Cue[] }> {
  const result = await readVideo(options, url, lengthSeconds, PROMPT, 180, (index, count) =>
    onProgress(count > 1 ? `Bölüm ${index + 1}/${count} çevriliyor…` : "Video izleniyor ve Türkçeye çevriliyor… Bu birkaç dakika sürebilir."), mimeType);
  if (!result.cues.length) throw new UserFacingError("Bu videoda çevrilecek bir konuşma ya da yazı bulunamadı.", "video");
  return result;
}

/**
 * Only the on-screen text, for videos whose speech came from captions. Text is
 * sparse, so 10-minute sections are enough: one extra request per 10 minutes.
 */
export async function readScreenText(options: GeminiOptions, url: string, lengthSeconds: number | null, onProgress: (message: string) => void): Promise<Cue[]> {
  const result = await readVideo(options, url, lengthSeconds, SCREEN_ONLY_PROMPT, 600, (index, count) =>
    onProgress(count > 1 ? `Ekrandaki yazılar okunuyor… (Bölüm ${index + 1}/${count})` : "Ekrandaki yazılar okunuyor…"));
  return result.cues.map(c => ({ ...c, kind: "screen" as const }));
}
