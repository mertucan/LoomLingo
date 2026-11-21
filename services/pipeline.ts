import { Cue, TranslationResult, UserFacingError } from "../types";
import { captionDensity, cuesToParagraphs, normalizeCues } from "../utils/cues";
import { resetText } from "../utils/quota";
import { ParsedYoutubeLink } from "../utils/youtubeLink";
import { getCached, saveCached } from "./cache";
import { GeminiOptions } from "./gemini";
import { readScreenText, translateYoutubeVideo } from "./geminiVideo";
import { LARGE_VIDEO_BYTES, LocalVideo, uploadToGemini } from "./localVideo";
import { logEvent } from "./log";
import { isExhaustedToday, quotaUsedUpUntil, recordDailyQuota } from "./quota";
import { getApiKey, getSettings } from "./settings";
import { getCaptionTranscript, getVideoInfo } from "./transcript";
import { translateCaptions } from "./translate";

/** Caption tracks with less speech than this (characters per minute) are treated as unusable. */
const MIN_CAPTION_DENSITY = 60;

export type PipelineCallbacks = {
  onProgress: (message: string) => void;
  /** Asked before translating a video longer than an hour. */
  confirm: (title: string, message: string) => Promise<boolean>;
};

/** Gemini settings shared by translation, steps and questions; stops early when the key is missing or the day's quota is used up. */
export async function geminiOptions(onProgress?: (message: string) => void): Promise<GeminiOptions> {
  const apiKey = getApiKey();
  if (!apiKey) throw new UserFacingError("Uygulamada Gemini anahtarı yok. Uygulamanın yeniden kurulması gerekiyor.", "key");
  const usedUpUntil = await quotaUsedUpUntil();
  if (usedUpUntil) throw new UserFacingError(`Bugünkü ücretsiz çeviri hakkı doldu. ${usedUpUntil} yenilenir. Çevrilmiş videoları Geçmiş'ten izleyebilirsiniz.`, "quota");
  const settings = await getSettings();
  return {
    apiKey, glossary: settings.glossary, onDailyQuota: recordDailyQuota, isExhausted: isExhaustedToday,
    onWait: seconds => onProgress?.(`Servis yoğun, ${seconds} saniye bekleniyor…`),
  };
}

/**
 * Captions carry only the speech; text shown on screen (instructions, measurements)
 * is read from the video separately and merged by time. If that extra look fails,
 * the speech translation is kept as it is.
 */
async function withScreenText(options: GeminiOptions, url: string, lengthSeconds: number | null, translated: { sourceLanguage: string; cues: Cue[] }, onProgress: (message: string) => void) {
  try {
    const screen = await readScreenText(options, url, lengthSeconds, onProgress);
    return screen.length ? { ...translated, cues: normalizeCues([...translated.cues, ...screen], lengthSeconds) } : translated;
  } catch (error) {
    if (error instanceof UserFacingError && error.code === "network") throw error;
    logEvent(`Ekran yazıları okunamadı: ${error instanceof Error ? error.message : String(error)}`);
    return translated;
  }
}

/** Cache first, then captions + Gemini text translation (plus on-screen text), then Gemini video input. */
export async function translateVideo(link: ParsedYoutubeLink, { onProgress, confirm }: PipelineCallbacks): Promise<TranslationResult | null> {
  onProgress("Daha önce çevrilmiş mi diye bakılıyor…");
  const saved = await getCached(link.videoId);
  if (saved?.cues) return saved;

  const options = await geminiOptions(onProgress);

  onProgress("Video bilgileri alınıyor…");
  const info = await getVideoInfo(link.videoId);
  if (info.status === "unavailable") throw new UserFacingError("Bu video bulunamadı. Silinmiş ya da link yanlış olabilir.", "video");
  const base = { videoId: link.videoId, url: link.canonicalUrl, title: info.title ?? "YouTube videosu", createdAt: new Date().toISOString(), lengthSeconds: info.lengthSeconds };

  onProgress("Altyazı aranıyor…");
  const captions = await getCaptionTranscript(info).catch(error => { if (error instanceof UserFacingError) throw error; return null; });
  const useCaptions = !!captions && captionDensity(captions.cues, info.lengthSeconds) >= MIN_CAPTION_DENSITY;
  if ((info.lengthSeconds ?? 0) > 3600) {
    const ok = await confirm("Uzun video", `${Math.round((info.lengthSeconds ?? 0) / 60)} dakikalık bir video. Çevirisi uzun sürer ve günlük hakkın çoğunu kullanabilir. Çevrilsin mi?`);
    if (!ok) return null;
  }

  try {
    const translated = useCaptions && captions
      ? { ...await withScreenText(options, link.canonicalUrl, info.lengthSeconds, await translateCaptions(options, captions, onProgress), onProgress), method: "captions" as const }
      : { ...await translateYoutubeVideo(options, link.canonicalUrl, info.lengthSeconds, onProgress), method: "gemini-video" as const };
    // The YouTube title is kept; Gemini's Turkish title is only used for videos from the phone.
    const { sourceLanguage, cues, method } = translated;
    const result: TranslationResult = { ...base, sourceLanguage, cues, method, paragraphs: cuesToParagraphs(cues) };
    await saveCached(result);
    return result;
  } catch (error) {
    if (error instanceof UserFacingError && error.code === "quota") throw new UserFacingError(`${error.userMessage} ${resetText()} yenilenir.`, "quota");
    throw error;
  }
}

/**
 * A video from the phone (shared or picked): saved translation first, otherwise
 * upload it to Gemini and read speech and on-screen text from it.
 */
export async function translateLocalVideo(video: LocalVideo, { onProgress, confirm }: PipelineCallbacks): Promise<TranslationResult | null> {
  const saved = await getCached(video.id);
  if (saved?.cues) return saved;
  const options = await geminiOptions(onProgress);
  if (video.sizeBytes > LARGE_VIDEO_BYTES && !(await confirm("Büyük video", `Bu video ${Math.round(video.sizeBytes / 1024 / 1024)} MB. Yüklemesi uzun sürer; Wi-Fi'de olmanız iyi olur. Devam edilsin mi?`))) return null;
  if ((video.lengthSeconds ?? 0) > 3600 && !(await confirm("Uzun video", `${Math.round((video.lengthSeconds ?? 0) / 60)} dakikalık bir video. Çevirisi uzun sürer ve günlük hakkın çoğunu kullanabilir. Çevrilsin mi?`))) return null;
  try {
    const uri = await uploadToGemini(options.apiKey, video, onProgress);
    const translated = await translateYoutubeVideo(options, uri, video.lengthSeconds, onProgress, video.mimeType);
    const result: TranslationResult = {
      videoId: video.id, url: video.fileUri, title: translated.title ?? video.title, sourceLanguage: translated.sourceLanguage,
      cues: translated.cues, paragraphs: cuesToParagraphs(translated.cues), createdAt: new Date().toISOString(), method: "gemini-video",
      lengthSeconds: video.lengthSeconds, source: "file", fileUri: video.fileUri, thumbnailUri: video.thumbnailUri,
    };
    await saveCached(result);
    return result;
  } catch (error) {
    if (error instanceof UserFacingError && error.code === "quota") throw new UserFacingError(`${error.userMessage} ${resetText()} yenilenir.`, "quota");
    throw error;
  }
}
