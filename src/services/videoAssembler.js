/**
 * videoAssembler.js
 * Combines scene images into an MP4 video with captions using ffmpeg.
 * Requires ffmpeg to be installed on the system (brew install ffmpeg / apt install ffmpeg).
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { writeFile, mkdir, rm } from "fs/promises";
import path from "path";
import https from "https";
import http from "http";
import os from "os";
import { randomUUID } from "crypto";

const execFileAsync = promisify(execFile);

const SCENE_DURATION = 7;   // seconds each image is shown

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

// ─── text helpers ─────────────────────────────────────────────────

/**
 * Word-wrap text into lines of at most maxChars characters.
 * Returns an array of caption lines.
 */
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

// ─── image persistence ────────────────────────────────────────────

/** Download an http/https URL to a local file path. */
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

/** Decode a base64 data URL and write PNG bytes to dest. */
async function saveBase64(dataUrl, dest) {
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  await writeFile(dest, Buffer.from(base64, "base64"));
}

/** Persist any imageUrl (https or data:) to a temp PNG file. */
async function saveImage(imageUrl, dest) {
  if (imageUrl.startsWith("data:")) {
    await saveBase64(imageUrl, dest);
  } else {
    await downloadUrl(imageUrl, dest);
  }
}

// ─── ffmpeg builder ───────────────────────────────────────────────

function buildFfmpegArgs(imagePaths, scenes, captionSegmentsByScene, outputPath, layout, includeCaptions) {
  const args = [];
  const captionPaddingPx = 10;
  const captionStrokePx = 2;
  const captionShadowPx = 2;
  const captionSafetyPx = 4;
  const horizontalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;
  const verticalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;
  const captionBoxWidth = Math.floor(layout.width * layout.maxTextWidthRatio);
  const maxAllowedBoxWidth = Math.floor(layout.width * 0.62);

  // One looped input per scene
  for (const imgPath of imagePaths) {
    args.push("-loop", "1", "-t", String(SCENE_DURATION), "-i", imgPath);
  }

  // Build filter_complex
  const filterParts = [];
  const concatInputs = [];

  for (let i = 0; i < scenes.length; i++) {
    const scaleAndPad =
      `[${i}:v]` +
      `scale=${layout.width}:${layout.height}:force_original_aspect_ratio=decrease,` +
      `pad=${layout.width}:${layout.height}:(ow-iw)/2:(oh-ih)/2`;

    if (includeCaptions) {
      const segments = captionSegmentsByScene[i] || [];
      let captionChain = scaleAndPad;

      for (const segment of segments) {
        const lineFilePaths = Array.isArray(segment.lineFilePaths) ? segment.lineFilePaths : [];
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
        const boxHeight = textBlockHeight + verticalInsetPx * 2;
        const boxY = Number(((layout.height - boxHeight) / 2).toFixed(3));
        const textStartY = Number(((layout.height - textBlockHeight) / 2).toFixed(3));

        captionChain +=
          `,drawbox=` +
          `x=${boxX}:` +
          `y=${boxY}:` +
          `w=${segmentBoxWidth}:` +
          `h=${boxHeight}:` +
          `color=red@0.45:` +
          `t=fill:` +
          `enable='between(t\\,${segment.start}\\,${segment.end})'`;

        for (let lineIndex = 0; lineIndex < lineFilePaths.length; lineIndex++) {
          const captionPath = escapeFilterValue(lineFilePaths[lineIndex]);
          const lineY = Number((textStartY + lineIndex * (layout.captionFontSize + layout.lineSpacing)).toFixed(3));

          captionChain +=
          `,drawtext=` +
          `textfile='${captionPath}':` +
          `reload=0:` +
          `fontsize=${layout.captionFontSize}:` +
          `fontcolor=white:` +
          `x=(w-text_w)/2:` +
          `y=${lineY}:` +
          `alpha=0.96:` +
          `box=0:` +
          `borderw=2:bordercolor=black@0.65:` +
          `shadowx=2:shadowy=2:shadowcolor=black@0.55:` +
          `fix_bounds=1:` +
            `enable='between(t\\,${segment.start}\\,${segment.end})'`;
        }
      }

      filterParts.push(`${captionChain}[v${i}]`);
    } else {
      filterParts.push(`${scaleAndPad}[v${i}]`);
    }

    concatInputs.push(`[v${i}]`);
  }

  const concatFilter =
    `${concatInputs.join("")}concat=n=${scenes.length}:v=1:a=0[out]`;
  filterParts.push(concatFilter);

  args.push("-filter_complex", filterParts.join(";"));
  args.push("-map", "[out]");
  args.push("-c:v", "libx264");
  args.push("-preset", "fast");
  args.push("-pix_fmt", "yuv420p");
  args.push("-y", outputPath);   // overwrite without prompt

  return args;
}

async function runFfmpeg(args) {
  const candidateBinaries = [];

  if (process.env.FFMPEG_BIN) {
    candidateBinaries.push(process.env.FFMPEG_BIN);
  }

  try {
    const { stdout } = await execFileAsync("brew", ["--prefix", "ffmpeg-full"]);
    const brewPrefix = String(stdout || "").trim();
    if (brewPrefix) {
      candidateBinaries.push(`${brewPrefix}/bin/ffmpeg`);
    }
  } catch {
    // ignore - brew may not exist on non-macOS systems
  }

  candidateBinaries.push(
    "ffmpeg-full",
    "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg",
    "ffmpeg"
  );

  let lastError;

  for (const binary of [...new Set(candidateBinaries)]) {
    try {
      await execFileAsync(binary, args, { maxBuffer: 100 * 1024 * 1024 });
      return;
    } catch (error) {
      lastError = error;
      const stderr = String(error?.stderr || "");

      if (error?.code === "ENOENT") {
        continue;
      }

      if (stderr.includes("No such filter: 'drawtext'")) {
        continue;
      }
    }
  }

  throw new Error(
    `Failed to run ffmpeg with caption support. Last error: ${lastError?.message || "Unknown error"}`
  );
}

// ─── public API ───────────────────────────────────────────────────

/**
 * Assemble scenes into an MP4 video.
 *
 * @param {Array<{id:number, phrase:string, imageUrl:string}>} scenesWithImages
 * @param {string} outputPath  defaults to "output/video.mp4"
 * @returns {Promise<string>}  resolved absolute path of the output file
 */
export async function assembleVideo(
  scenesWithImages,
  outputPath = "output/video.mp4",
  { aspectRatio = "9:16", includeCaptions = true } = {}
) {
  const normalizedAspectRatio = aspectRatio === "16:9" ? "16:9" : "9:16";
  const layout = VIDEO_LAYOUTS[normalizedAspectRatio];
  const maxCharsPerLine = estimateMaxCharsPerLine(layout);
  const maxAllowedBoxWidth = Math.floor(layout.width * 0.62);
  const captionPaddingPx = 10;
  const captionStrokePx = 2;
  const captionShadowPx = 2;
  const captionSafetyPx = 4;
  const horizontalInsetPx = captionPaddingPx + captionStrokePx + captionShadowPx + captionSafetyPx;

  const tmpDir = path.join(os.tmpdir(), `video-gen-${randomUUID()}`);
  await mkdir(tmpDir, { recursive: true });

  const absOutput = path.resolve(outputPath);
  await mkdir(path.dirname(absOutput), { recursive: true });

  try {
    // 1. Save all images to temp PNGs
    const imagePaths = [];
    const captionSegmentsByScene = [];
    for (const scene of scenesWithImages) {
      const imageDest = path.join(tmpDir, `scene_${scene.id}.png`);

      await saveImage(scene.imageUrl, imageDest);

      if (includeCaptions) {
        const segments = buildTimedCaptionSegments(scene.phrase, SCENE_DURATION);
        const segmentFiles = [];

        for (let index = 0; index < segments.length; index++) {
          const segment = segments[index];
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
            const linePath = path.join(tmpDir, `scene_${scene.id}_caption_${index + 1}_line_${lineIndex + 1}.txt`);
            await writeFile(linePath, captionLines[lineIndex], "utf8");
            lineFilePaths.push(linePath);
          }

          segmentFiles.push({
            start: segment.start,
            end: segment.end,
            boxWidth,
            lineFilePaths
          });
        }

        captionSegmentsByScene.push(segmentFiles);
      } else {
        captionSegmentsByScene.push([]);
      }

      imagePaths.push(imageDest);
    }

    // 2. Run ffmpeg
    const args = buildFfmpegArgs(
      imagePaths,
      scenesWithImages,
      captionSegmentsByScene,
      absOutput,
      layout,
      includeCaptions
    );
    await runFfmpeg(args);

    return absOutput;
  } finally {
    // 3. Always clean up temp PNGs
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
