import { execFile } from "child_process";
import { promisify } from "util";
import { readFile, writeFile, mkdir, rm } from "fs/promises";
import path from "path";
import https from "https";
import http from "http";
import os from "os";
import { randomUUID } from "crypto";
import OpenAI from "openai";

const execFileAsync = promisify(execFile);
let openAiTtsClient;

const VIDEO_LAYOUTS = {
  "9:16": {
    width: 1080,
    height: 1920,
    captionFontSize: 44,
    maxTextWidthRatio: 0.7,
    maxCaptionLines: 3,
    captionTopPadding: 190,
    captionBoxBorder: 16,
    lineSpacing: 12
  },
  "16:9": {
    width: 1920,
    height: 1080,
    captionFontSize: 42,
    maxTextWidthRatio: 0.7,
    maxCaptionLines: 3,
    captionTopPadding: 90,
    captionBoxBorder: 14,
    lineSpacing: 10
  }
};

function wrapText(text, maxChars, maxLines) {
  const normalized = String(text || "")
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\\n/g, " ")
    .replace(/\r\n?/g, " ")
    .replace(/[\u200B-\u200F\u2028\u2029\u2060\uFEFF]/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\u25A1\uFFFD]/g, "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const words = normalized.split(" ");
  const lines = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }

  if (current) {
    lines.push(current);
  }

  return lines;
}

function estimateMaxCharsPerLine(layout) {
  const captionWidthPx = Math.floor(layout.width * layout.maxTextWidthRatio);
  const avgGlyphWidthPx = layout.captionFontSize * 0.55;
  const maxChars = Math.floor(captionWidthPx / avgGlyphWidthPx);
  return Math.max(12, maxChars);
}

function escapeFilterValue(text) {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

function escapeDrawtextText(text) {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/;/g, "\\;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/,/g, "\\,")
    .replace(/%/g, "\\%");
}

function splitLongChunkNaturally(text, targetWords = 8, hardMaxWords = 11) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= hardMaxWords) {
    return words.length ? [words.join(" ")] : [];
  }

  const naturalBreakWords = new Set([
    "and",
    "but",
    "or",
    "so",
    "because",
    "while",
    "when",
    "if",
    "then",
    "however",
    "therefore"
  ]);

  const chunks = [];
  let cursor = 0;

  while (cursor < words.length) {
    const remaining = words.length - cursor;
    if (remaining <= hardMaxWords) {
      chunks.push(words.slice(cursor).join(" "));
      break;
    }

    const minBreak = cursor + Math.max(5, Math.floor(targetWords * 0.75));
    const maxBreak = cursor + hardMaxWords;
    const desiredBreak = cursor + targetWords;
    let bestBreak = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let breakIndex = minBreak; breakIndex <= maxBreak; breakIndex++) {
      const previousWord = (words[breakIndex - 1] || "").toLowerCase().replace(/[^a-z]/g, "");
      const currentWord = (words[breakIndex] || "").toLowerCase().replace(/[^a-z]/g, "");

      const punctuationPause = /[,;:]$/.test(words[breakIndex - 1] || "");
      const conjunctionPause = naturalBreakWords.has(currentWord) || naturalBreakWords.has(previousWord);

      if (!punctuationPause && !conjunctionPause) {
        continue;
      }

      const score = Math.abs(breakIndex - desiredBreak);
      if (score < bestScore) {
        bestScore = score;
        bestBreak = breakIndex;
      }
    }

    const splitAt = bestBreak === -1 ? desiredBreak : bestBreak;
    chunks.push(words.slice(cursor, splitAt).join(" "));
    cursor = splitAt;
  }

  return chunks;
}

function splitPhraseIntoChunks(phrase) {
  const normalized = phrase.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const sentenceLikeParts = normalized
    .split(/(?<=[.!?;:])\s+/)
    .flatMap((part) => part.split(/,\s+(?=(?:and|but|or|so|because|while|when|if)\b)/i))
    .map((part) => part.trim())
    .filter(Boolean);

  const baseParts = sentenceLikeParts.length ? sentenceLikeParts : [normalized];
  return baseParts.flatMap((part) => splitLongChunkNaturally(part));
}

function buildTimedCaptionSegments(phrase, durationSec) {
  const chunks = splitPhraseIntoChunks(phrase);
  if (!chunks.length || durationSec <= 0) {
    return [];
  }

  const weights = chunks.map((chunk) => Math.max(1, chunk.length));
  const totalWeight = weights.reduce((sum, current) => sum + current, 0);
  const safeDuration = Math.max(0.3, durationSec);

  let cursor = 0;
  return chunks.map((chunk, index) => {
    const ratio = weights[index] / totalWeight;
    const segmentDuration = Number((safeDuration * ratio).toFixed(3));
    const start = Number(cursor.toFixed(3));
    const end = Number((index === chunks.length - 1 ? safeDuration : cursor + segmentDuration).toFixed(3));
    cursor = end;
    return { text: chunk, start, end };
  });
}

function buildTimedWordHighlights(text, segmentStart, segmentEnd) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) {
    return [];
  }

  const safeStart = Number(segmentStart) || 0;
  const safeEnd = Number(segmentEnd) || safeStart;
  const totalDuration = Math.max(0.08, safeEnd - safeStart);
  const highlightAdvanceSec = Number(process.env.CAPTION_HIGHLIGHT_ADVANCE_SEC || 0.08);
  const weights = words.map((word) => {
    const hasPausePunctuation = /[.,!?;:]$/.test(String(word).trim());
    return 1 + (hasPausePunctuation ? 0.2 : 0);
  });
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);

  let cursor = safeStart;
  return words.map((word, index) => {
    const ratio = weights[index] / totalWeight;
    const wordDuration = Number((totalDuration * ratio).toFixed(3));
    const start = Number(cursor.toFixed(3));
    const end = Number((index === words.length - 1 ? safeEnd : cursor + wordDuration).toFixed(3));
    cursor = end;
    const shiftedStart = Number(Math.max(safeStart, start - highlightAdvanceSec).toFixed(3));
    const shiftedEnd = Number(Math.max(shiftedStart + 0.04, end - highlightAdvanceSec).toFixed(3));

    return {
      text: word,
      start: shiftedStart,
      end: Number(Math.min(safeEnd, shiftedEnd).toFixed(3))
    };
  });
}

function mapWordsToCaptionLinePositions(wordHighlights, captionLines) {
  const lineWordTokens = [];

  for (let lineIndex = 0; lineIndex < captionLines.length; lineIndex++) {
    const line = String(captionLines[lineIndex] || "");
    const matches = line.matchAll(/\S+/g);
    for (const match of matches) {
      lineWordTokens.push({
        lineIndex,
        prefixChars: Number(match.index) || 0,
        lineLength: line.length
      });
    }
  }

  return wordHighlights.map((word, index) => {
    const token = lineWordTokens[index] || { lineIndex: 0, prefixChars: 0, lineLength: 0 };
    return {
      ...word,
      lineIndex: token.lineIndex,
      prefixChars: token.prefixChars,
      lineLength: token.lineLength
    };
  });
}

function normalizeTransitionNames(input) {
  if (!input) return [];

  const rawValues = Array.isArray(input) ? input : String(input).split(",");
  return rawValues
    .map((value) => String(value).trim())
    .filter(Boolean);
}

// ── Animation helpers ─────────────────────────────────────────────────────────

const ALL_ANIMATION_STYLES = ["left_to_right", "top_to_bottom", "shake", "zoom_in", "zoom_out"];
const DEFAULT_ANIMATION_POOL = ["left_to_right", "top_to_bottom", "shake", "zoom_in", "zoom_out"];

function normalizeAnimationPolicy(raw) {
  if (raw == null || raw === "" || String(raw).trim().toLowerCase() === "auto") {
    return { mode: "auto", pool: DEFAULT_ANIMATION_POOL };
  }

  if (Array.isArray(raw)) {
    const pool = raw.map((s) => String(s).trim()).filter((s) => ALL_ANIMATION_STYLES.includes(s));
    return pool.length ? { mode: "pool", pool } : { mode: "auto", pool: DEFAULT_ANIMATION_POOL };
  }

  const val = String(raw).trim().replace(/^['"]+|['"]+$/g, "");

  if (val.toLowerCase() === "auto") return { mode: "auto", pool: DEFAULT_ANIMATION_POOL };

  if (val.startsWith("[")) {
    try {
      const arr = JSON.parse(val);
      if (Array.isArray(arr)) return normalizeAnimationPolicy(arr);
    } catch {}
  }

  if (val.includes(",")) return normalizeAnimationPolicy(val.split(","));

  if (ALL_ANIMATION_STYLES.includes(val)) return { mode: "fixed", style: val };

  return { mode: "auto", pool: DEFAULT_ANIMATION_POOL };
}

function createAnimationChooser(globalPolicyRaw) {
  const policy = normalizeAnimationPolicy(globalPolicyRaw);
  return function chooseAnimationStyle() {
    if (policy.mode === "fixed") return policy.style;
    const pool = policy.pool;
    return pool[Math.floor(Math.random() * pool.length)];
  };
}

function buildAnimationFilter(style, outW, outH, durationSec, fps = 30) {
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const scaledW = Math.round(outW * 1.20);
  const scaledH = Math.round(outH * 1.20);
  const baseScale =
    `scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,` +
    `crop=${scaledW}:${scaledH}`;

  if (style === "left_to_right") {
    const maxPan = scaledW - outW;
    return (
      `${baseScale},` +
      `crop=${outW}:${outH}:x='${maxPan}*(t/${durationSec})':y='(${scaledH}-${outH})/2'`
    );
  }

  if (style === "top_to_bottom") {
    const maxPan = scaledH - outH;
    return (
      `${baseScale},` +
      `crop=${outW}:${outH}:x='(${scaledW}-${outW})/2':y='${maxPan}*(t/${durationSec})'`
    );
  }

  if (style === "shake") {
    return (
      `${baseScale},` +
      `crop=${outW}:${outH}:x='(${scaledW}-${outW})/2+8*sin(20*t)':y='(${scaledH}-${outH})/2+5*sin(25*t)'`
    );
  }

  if (style === "zoom_out") {
    return (
      `scale=${outW * 2}:${outH * 2}:force_original_aspect_ratio=increase,` +
      `crop=${outW * 2}:${outH * 2},` +
      `zoompan=z='max(1.0,1.20-0.20*(on/${totalFrames}))':` +
      `x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':` +
      `d=1:s=${outW}x${outH}:fps=${fps}`
    );
  }

  // zoom_in (default)
  return (
    `scale=${outW * 2}:${outH * 2}:force_original_aspect_ratio=increase,` +
    `crop=${outW * 2}:${outH * 2},` +
    `zoompan=z='min(1.20,1.0+0.20*(on/${totalFrames}))':` +
    `x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':` +
    `d=1:s=${outW}x${outH}:fps=${fps}`
  );
}

function downloadUrl(url, dest) {
  return new Promise((resolve, reject) => {
    const transport = url.startsWith("https") ? https : http;

    transport.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} downloading image`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", async () => {
        await writeFile(dest, Buffer.concat(chunks));
        resolve();
      });
      res.on("error", reject);
    }).on("error", reject);
  });
}

async function saveBase64(dataUrl, dest) {
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  await writeFile(dest, Buffer.from(base64, "base64"));
}

async function saveImage(imageUrl, dest) {
  if (imageUrl.startsWith("data:")) {
    await saveBase64(imageUrl, dest);
  } else {
    await downloadUrl(imageUrl, dest);
  }
}

async function resolveFfmpegBinary() {
  const candidates = [];
  if (process.env.FFMPEG_BIN) {
    candidates.push(process.env.FFMPEG_BIN);
  }

  try {
    const { stdout } = await execFileAsync("brew", ["--prefix", "ffmpeg-full"]);
    const brewPrefix = String(stdout || "").trim();
    if (brewPrefix) {
      candidates.push(`${brewPrefix}/bin/ffmpeg`);
    }
  } catch {
    // ignore
  }

  candidates.push("ffmpeg-full", "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg", "ffmpeg");

  for (const binary of [...new Set(candidates)]) {
    try {
      await execFileAsync(binary, ["-version"]);
      return binary;
    } catch {
      // try next
    }
  }

  throw new Error("ffmpeg binary not found. Install ffmpeg or set FFMPEG_BIN.");
}

async function resolveFfprobeBinary() {
  if (process.env.FFPROBE_BIN) {
    try {
      await execFileAsync(process.env.FFPROBE_BIN, ["-version"]);
      return process.env.FFPROBE_BIN;
    } catch {
      // continue
    }
  }

  try {
    const { stdout } = await execFileAsync("brew", ["--prefix", "ffmpeg-full"]);
    const brewPrefix = String(stdout || "").trim();
    if (brewPrefix) {
      const candidate = `${brewPrefix}/bin/ffprobe`;
      await execFileAsync(candidate, ["-version"]);
      return candidate;
    }
  } catch {
    // ignore
  }

  const fallbackCandidates = ["ffprobe", "/opt/homebrew/opt/ffmpeg-full/bin/ffprobe"];
  for (const candidate of fallbackCandidates) {
    try {
      await execFileAsync(candidate, ["-version"]);
      return candidate;
    } catch {
      // try next
    }
  }

  throw new Error("ffprobe binary not found. Install ffmpeg or set FFPROBE_BIN.");
}

async function generateVoiceoverWithSay(text, outputAiffPath, { voice = "Daniel", rate = 145 } = {}) {
  await execFileAsync("say", ["-v", voice, "-r", String(rate), "-o", outputAiffPath, text], {
    maxBuffer: 20 * 1024 * 1024
  });

  return outputAiffPath;
}

function getOpenAiTtsClient() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required for OpenAI TTS.");
  }

  if (!openAiTtsClient) {
    openAiTtsClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }

  return openAiTtsClient;
}

async function generateVoiceoverWithOpenAi(text, outputMp3Path, { voice = "onyx", speed = 0.92 } = {}) {
  const client = getOpenAiTtsClient();
  const model = process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts";

  const response = await client.audio.speech.create({
    model,
    voice,
    input: text,
    format: "mp3",
    speed
  });

  const audioBuffer = Buffer.from(await response.arrayBuffer());
  await writeFile(outputMp3Path, audioBuffer);
  return outputMp3Path;
}

async function generateVoiceoverFile(
  text,
  outputBasePath,
  { provider = "openai", voice = "onyx", rate = 145, speed = 0.92, fallbackToSay = true } = {}
) {
  if (provider === "openai") {
    try {
      const mp3Path = `${outputBasePath}.mp3`;
      return await generateVoiceoverWithOpenAi(text, mp3Path, { voice, speed });
    } catch (error) {
      if (!fallbackToSay) {
        throw error;
      }
    }
  }

  const aiffPath = `${outputBasePath}.aiff`;
  return generateVoiceoverWithSay(text, aiffPath, {
    voice: provider === "openai" ? "Daniel" : voice,
    rate
  });
}

async function getAudioDurationSec(audioPath, ffprobeBin) {
  const { stdout } = await execFileAsync(
    ffprobeBin,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      audioPath
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );

  const value = Number(String(stdout || "").trim());
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Unable to read audio duration for ${audioPath}`);
  }

  return value;
}

function buildVoiceoverFfmpegArgs({
  imagePaths,
  audioPaths,
  durations,
  phrases,
  captionSegmentsByScene,
  outputPath,
  layout,
  includeCaptions,
  transitionNames = [],
  transitionDurationSec = 0.45,
  animationStyles = []
}) {
  const args = [];
  const captionPaddingPx = 10;
  const captionStrokePx = 2;
  const captionShadowPx = 2;
  const captionSafetyPx = 4;
  const horizontalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;
  const verticalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;
  const captionBoxWidth = Math.floor(layout.width * layout.maxTextWidthRatio);
  const maxAllowedBoxWidth = Math.floor(layout.width * 0.62);
  const normalizedTransitions = normalizeTransitionNames(transitionNames);
  const canUseTransitions = normalizedTransitions.length > 0 && phrases.length > 1;

  const imageDurations = durations.map((duration, index) => {
    if (!canUseTransitions) {
      return duration;
    }
    if (index < durations.length - 1) {
      return Number((duration + transitionDurationSec).toFixed(3));
    }
    return duration;
  });

  const minimumSceneDuration = Math.min(...durations);
  const safeTransitionDuration = Number(
    Math.max(0.05, Math.min(Number(transitionDurationSec) || 0.45, minimumSceneDuration / 3)).toFixed(3)
  );
  const useTransitions = canUseTransitions && minimumSceneDuration > 0.2;

  for (let i = 0; i < imagePaths.length; i++) {
    args.push("-loop", "1", "-t", String(imageDurations[i]), "-i", imagePaths[i]);
    args.push("-i", audioPaths[i]);
  }

  const filterParts = [];
  const concatInputs = [];

  for (let i = 0; i < phrases.length; i++) {
    const imageInputIndex = i * 2;
    const audioInputIndex = i * 2 + 1;

    const animStyle = animationStyles[i] || "zoom_in";
    const animFilter = buildAnimationFilter(animStyle, layout.width, layout.height, durations[i], 30);
    const scaleAndPad =
      `[${imageInputIndex}:v]` +
      `${animFilter},` +
      `pad=${layout.width}:${layout.height}:(ow-iw)/2:(oh-ih)/2,` +
      `fps=30`;

    if (includeCaptions) {
      const segments = captionSegmentsByScene[i] || [];
      let captionChain = scaleAndPad;

      for (const segment of segments) {
        const lineFilePaths = Array.isArray(segment.lineFilePaths) ? segment.lineFilePaths : [];
        const wordHighlights = Array.isArray(segment.wordHighlights) ? segment.wordHighlights : [];
        if (!lineFilePaths.length) {
          continue;
        }

        const segmentBoxWidth = Number(
          Math.max(140, Math.min(maxAllowedBoxWidth, Number(segment.boxWidth) || captionBoxWidth)).toFixed(3)
        );
        const boxX = Number(((layout.width - segmentBoxWidth) / 2).toFixed(3));
        const lineCount = lineFilePaths.length;
        const textBlockHeight =
          lineCount * layout.captionFontSize + Math.max(0, lineCount - 1) * layout.lineSpacing;
        
        // Calculate text position based on CAPTION_POSITION environment variable
        const captionPosition = String(process.env.CAPTION_POSITION || 'middle').toLowerCase();
        let textStartY;
        if (captionPosition === 'top') {
          textStartY = Number((layout.captionFontSize * 0.5).toFixed(3));
        } else if (captionPosition === 'bottom') {
          textStartY = Number((layout.height - textBlockHeight - layout.captionFontSize * 0.5).toFixed(3));
        } else {
          // middle (default)
          textStartY = Number(((layout.height - textBlockHeight) / 2).toFixed(3));
        }

        for (const wordHighlight of wordHighlights) {
          const wordPath = escapeFilterValue(wordHighlight.filePath || "");
          if (!wordPath) {
            continue;
          }

          const wordLineIndex = Number.isInteger(wordHighlight.lineIndex)
            ? wordHighlight.lineIndex
            : 0;
          const prefixChars = Number(wordHighlight.prefixChars) || 0;
          const lineLength = Number(wordHighlight.lineLength) || 0;
          const avgGlyphWidth = layout.captionFontSize * 0.58;
          const estimatedLineWidth = Math.max(layout.captionFontSize * 0.6, lineLength * avgGlyphWidth);
          const estimatedLineStartX = (layout.width - estimatedLineWidth) / 2;
          const wordX = Number((estimatedLineStartX + prefixChars * avgGlyphWidth).toFixed(3));
          const wordY = Number(
            (textStartY + wordLineIndex * (layout.captionFontSize + layout.lineSpacing)).toFixed(3)
          );

          // Show only the current word being spoken - red text with dark outline
          captionChain +=
            `,drawtext=` +
            `textfile='${wordPath}':` +
            `reload=0:` +
            `fontsize=${Math.max(40, Math.round(layout.captionFontSize * 1.4))}:` +
            `fontcolor=red:` +
            `x=${wordX}:` +
            `y=${wordY}:` +
            `alpha=1.0:` +
            `borderw=4:bordercolor=black@0.95:` +
            `shadowx=2:shadowy=2:shadowcolor=black@0.85:` +
            `box=0:` +
            `fix_bounds=1:` +
            `enable='between(t\\,${wordHighlight.start}\\,${wordHighlight.end})'`;
        }
      }

      filterParts.push(`${captionChain}[v${i}]`);
    } else {
      filterParts.push(`${scaleAndPad}[v${i}]`);
    }

    filterParts.push(
      `[${audioInputIndex}:a]` +
        `aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,` +
        `atrim=0:${durations[i]},asetpts=PTS-STARTPTS[a${i}]`
    );

    concatInputs.push(`[v${i}]`, `[a${i}]`);
  }

  if (useTransitions) {
    let runningDuration = imageDurations[0];
    let currentVideoLabel = "v0";

    for (let i = 1; i < phrases.length; i++) {
      const transitionName = normalizedTransitions[(i - 1) % normalizedTransitions.length];
      const nextVideoLabel = `vx${i}`;
      const offset = Number((runningDuration - safeTransitionDuration).toFixed(3));

      filterParts.push(
        `[${currentVideoLabel}][v${i}]xfade=transition=${transitionName}:duration=${safeTransitionDuration}:offset=${offset}[${nextVideoLabel}]`
      );

      runningDuration = runningDuration + imageDurations[i] - safeTransitionDuration;
      currentVideoLabel = nextVideoLabel;
    }

    const audioConcatInputs = Array.from({ length: phrases.length }, (_, index) => `[a${index}]`).join("");

    filterParts.push(`[${currentVideoLabel}]null[outv]`);
    filterParts.push(`${audioConcatInputs}concat=n=${phrases.length}:v=0:a=1[outa]`);
  } else {
    filterParts.push(`${concatInputs.join("")}concat=n=${phrases.length}:v=1:a=1[outv][outa]`);
  }

  args.push("-filter_complex", filterParts.join(";"));
  args.push("-map", "[outv]");
  args.push("-map", "[outa]");
  args.push("-c:v", "libx264");
  args.push("-preset", "fast");
  args.push("-pix_fmt", "yuv420p");
  args.push("-c:a", "aac");
  args.push("-b:a", "192k");
  args.push("-shortest");
  args.push("-y", outputPath);

  return args;
}

function parseFinalResponsePayload(raw) {
  const parsed = JSON.parse(raw);

  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (Array.isArray(parsed?.response)) {
    return parsed.response;
  }

  throw new Error("Invalid final response JSON. Expected an array or { response: [...] }.");
}

/**
 * Build narrated video from a finalResponse JSON.
 * @param {string} finalJsonPath
 * @param {string} outputVideoPath
 * @param {{aspectRatio?:"9:16"|"16:9", includeCaptions?:boolean, ttsProvider?:"openai"|"say", voice?:string, speechRate?:number, scenePaddingSec?:number}} options
 */
export async function assembleVideoFromFinalJsonWithVoiceover(
  finalJsonPath,
  outputVideoPath,
  {
    aspectRatio = "9:16",
    includeCaptions = true,
    ttsProvider = process.env.TTS_PROVIDER || "openai",
    voice = (process.env.TTS_PROVIDER || "openai") === "openai" ? "onyx" : "Daniel",
    speechRate = (process.env.TTS_PROVIDER || "openai") === "openai" ? 1.04 : 165,
    transitionNames = process.env.VIDEO_TRANSITIONS || "fade",
    transitionDurationSec = Number(process.env.VIDEO_TRANSITION_DURATION || 0.8),
    scenePaddingSec = 0.35,
    animationStyle = process.env.ANIMATION_STYLE || "auto"
  } = {}
) {
  const normalizedAspectRatio = aspectRatio === "16:9" ? "16:9" : "9:16";
  const layout = VIDEO_LAYOUTS[normalizedAspectRatio];
  const maxCharsPerLine = estimateMaxCharsPerLine(layout);

  const chooseAnimationStyle = createAnimationChooser(animationStyle);
  console.log(`[Animation] policy = ${animationStyle}`);
  const maxAllowedBoxWidth = Math.floor(layout.width * 0.62);
  const captionPaddingPx = 10;
  const captionStrokePx = 2;
  const captionShadowPx = 2;
  const captionSafetyPx = 4;
  const horizontalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;

  const ffmpegBin = await resolveFfmpegBinary();
  const ffprobeBin = await resolveFfprobeBinary();

  const absFinalJson = path.resolve(finalJsonPath);
  const absOutput = path.resolve(outputVideoPath);

  const fileRaw = await readFile(absFinalJson, "utf8");
  const scenes = parseFinalResponsePayload(fileRaw);

  if (!scenes.length) {
    throw new Error("No scenes found in final response JSON.");
  }

  for (const [index, scene] of scenes.entries()) {
    if (!scene?.phrase || !scene?.imageUrl) {
      throw new Error(`Scene ${index + 1} must include phrase and imageUrl.`);
    }
  }

  await mkdir(path.dirname(absOutput), { recursive: true });

  const tmpDir = path.join(os.tmpdir(), `video-voiceover-${randomUUID()}`);
  await mkdir(tmpDir, { recursive: true });

  try {
    const imagePaths = [];
    const audioPaths = [];
    const durations = [];
    const animationStyles = [];
    const captionSegmentsByScene = [];

    for (let i = 0; i < scenes.length; i++) {
      const id = i + 1;
      const scene = scenes[i];
      const imagePath = path.join(tmpDir, `scene_${id}.png`);
      const audioBasePath = path.join(tmpDir, `scene_${id}`);

      await saveImage(scene.imageUrl, imagePath);
      const audioPath = await generateVoiceoverFile(scene.phrase, audioBasePath, {
        provider: ttsProvider,
        voice,
        speed: speechRate,
        rate: Math.max(120, Math.round(Number(speechRate) || 152)),
        fallbackToSay: true
      });

      const duration = await getAudioDurationSec(audioPath, ffprobeBin);
      const finalSceneDuration = Number((duration + scenePaddingSec).toFixed(3));

      if (includeCaptions) {
        const timedSegments = buildTimedCaptionSegments(scene.phrase, duration);
        const segmentFiles = [];

        for (let segmentIndex = 0; segmentIndex < timedSegments.length; segmentIndex++) {
          const segment = timedSegments[segmentIndex];
          const wrappedLines = wrapText(
            segment.text,
            Math.max(12, Math.floor(maxCharsPerLine * 0.64)),
            2
          );
          const captionLines = wrappedLines.length
            ? wrappedLines
            : wrapText(scene.phrase, Math.max(12, Math.floor(maxCharsPerLine * 0.72)), 2);
          const longestLineLength = captionLines.reduce(
            (maxLength, line) => Math.max(maxLength, String(line || "").length),
            0
          );
          const estimatedTextWidth = Math.ceil(longestLineLength * layout.captionFontSize * 0.58);
          const boxWidth = Math.max(
            140,
            Math.min(
              maxAllowedBoxWidth,
              estimatedTextWidth + horizontalInsetPx * 2
            )
          );
          const lineFilePaths = [];

          for (let lineIndex = 0; lineIndex < captionLines.length; lineIndex++) {
            const linePath = path.join(tmpDir, `scene_${id}_caption_${segmentIndex + 1}_line_${lineIndex + 1}.txt`);
            await writeFile(linePath, captionLines[lineIndex], "utf8");
            lineFilePaths.push(linePath);
          }

          const wordHighlights = mapWordsToCaptionLinePositions(
            buildTimedWordHighlights(segment.text, segment.start, segment.end),
            captionLines
          );
          const safeWordHighlights = [];

          for (let wordIndex = 0; wordIndex < wordHighlights.length; wordIndex++) {
            const word = wordHighlights[wordIndex];
            const wordFilePath = path.join(
              tmpDir,
              `scene_${id}_caption_${segmentIndex + 1}_word_${wordIndex + 1}.txt`
            );
            await writeFile(wordFilePath, word.text, "utf8");
            safeWordHighlights.push({
              start: word.start,
              end: word.end,
              filePath: wordFilePath,
              lineIndex: word.lineIndex,
              prefixChars: word.prefixChars,
              lineLength: word.lineLength
            });
          }

          segmentFiles.push({
            start: segment.start,
            end: segment.end,
            boxWidth,
            lineFilePaths,
            wordHighlights: safeWordHighlights
          });
        }

        captionSegmentsByScene.push(segmentFiles);
      } else {
        captionSegmentsByScene.push([]);
      }

      animationStyles.push(chooseAnimationStyle());
      imagePaths.push(imagePath);
      audioPaths.push(audioPath);
      durations.push(finalSceneDuration);
    }

    const args = buildVoiceoverFfmpegArgs({
      imagePaths,
      audioPaths,
      durations,
      phrases: scenes.map((scene) => scene.phrase),
      captionSegmentsByScene,
      outputPath: absOutput,
      layout,
      includeCaptions,
      transitionNames,
      transitionDurationSec,
      animationStyles
    });

    await execFileAsync(ffmpegBin, args, { maxBuffer: 120 * 1024 * 1024 });
    return absOutput;
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
