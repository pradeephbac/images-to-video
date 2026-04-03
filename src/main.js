/**
 * Local runner — step-by-step pipeline with console output at each stage.
 * Steps: topic → script → scenes → images → save artifacts → assemble video → voiceover video
 * Usage:  node src/main.js [tone] [aspectRatio] [captions]
 *         node src/main.js storytelling 9:16 on
 *         node src/main.js educational 16:9 off
 */

import "dotenv/config";
import path from "path";
import { mkdir, writeFile } from "fs/promises";
import { AiController } from "./controllers/aiController.js";
import { processScenes } from "./processors/sceneProcessor.js";
import { ImageGenerator } from "./services/imageGenerator.js";
import { formatFinalResponse } from "./formatters/responseFormatter.js";
import { assembleVideoFromFinalJsonWithVoiceover } from "./services/videoAssemblerFromJson.js";
import { validateConfig } from "./config.js";

validateConfig();

const cliArgs = process.argv.slice(2);

const TONE = cliArgs.find((arg) => ["storytelling", "educational"].includes(arg)) || "storytelling";
const ASPECT_RATIO = cliArgs.find((arg) => ["9:16", "16:9"].includes(arg))
  || (process.env.VIDEO_ASPECT_RATIO === "16:9" ? "16:9" : "9:16");
const CAPTION_FLAG = cliArgs.find((arg) => ["on", "off"].includes(arg));
const INCLUDE_CAPTIONS = CAPTION_FLAG
  ? CAPTION_FLAG === "on"
  : process.env.VIDEO_CAPTIONS !== "off";
const SEP = "─".repeat(60);

// ─── helpers ──────────────────────────────────────────────────────

function step(label) {
  console.log(`\n${SEP}`);
  console.log(`  STEP: ${label}`);
  console.log(SEP);
}

function log(label, value) {
  if (typeof value === "object") {
    console.log(`\n[${label}]`);
    console.dir(value, { depth: null, colors: true });
  } else {
    console.log(`\n[${label}]\n${value}`);
  }
}

function buildRunBaseName(prefix) {
  const now = new Date();
  const safeTimestamp = now.toISOString().replace(/[:.]/g, "-");
  return `${prefix}-${safeTimestamp}`;
}

// ─── runner ───────────────────────────────────────────────────────

async function main() {
  console.log(`\n${"═".repeat(60)}`);
  console.log(`  AI Short Video Content Generator — Local Runner`);
  console.log(`  Tone: ${TONE}`);
  console.log(`  Aspect Ratio: ${ASPECT_RATIO}`);
  console.log(`  Captions: ${INCLUDE_CAPTIONS ? "on" : "off"}`);
  console.log(`${"═".repeat(60)}`);

  const aiController = new AiController();
  const imageGenerator = new ImageGenerator();

  // Step 1 — Topic
  step("1 / 6  Generate Topic");
  const { topic } = await aiController.generateTopic();
  log("topic", topic);

  // Step 2 — Script
  step("2 / 6  Generate Script");
  const { script } = await aiController.generateScript({ topic, tone: TONE });
  log("script", script);
  log("word count", script.split(/\s+/).length);

  // Step 3 — Scene breakdown
  step("3 / 6  Break into Scenes (raw from AI)");
  const { scenes: rawScenes } = await aiController.generateScenes({ topic, script });
  log("rawScenes", rawScenes);

  // Step 4 — Process / validate scenes
  step("4 / 6  Process & Validate Scenes");
  const cleanedScenes = processScenes(rawScenes);
  log("cleanedScenes", cleanedScenes);

  // Step 5 — Image generation
  step("5 / 6  Generate Images (1 per scene)");
  const scenesWithImages = [];

  for (const scene of cleanedScenes) {
    console.log(`\n  → Generating image for scene ${scene.id} …`);
    const image = await imageGenerator.generateImage({ prompt: scene.imagePrompt });
    const result = { ...scene, imageUrl: image.imageUrl };
    log(`scene ${scene.id} result`, result);
    scenesWithImages.push(result);
  }

  // Final — Formatted output
  console.log(`\n${"═".repeat(60)}`);
  console.log("  FINAL RESPONSE");
  console.log(`${"═".repeat(60)}`);
  const finalPayload = formatFinalResponse(scenesWithImages);
  log("topic", topic);
  log("script", script);
  log("response (phrase + imageUrl per scene)", finalPayload.response);

  // Step 6 — Save JSON + Generate Narrated Video
  step("6 / 6  Save JSON + Generate Narrated Video  [TTS + ffmpeg]");
  const outputDir = path.resolve("output");
  await mkdir(outputDir, { recursive: true });

  const runBaseName = buildRunBaseName("openai");
  const runDir = path.join(outputDir, runBaseName);
  await mkdir(runDir, { recursive: true });

  const jsonPath = path.join(runDir, "artifact.json");
  const finalPayloadPath = path.join(runDir, "finalResponse.json");
  const voiceVideoPath = path.join(runDir, "final.mp4");

  const artifact = {
    meta: {
      provider: "openai",
      generatedAt: new Date().toISOString(),
      tone: TONE,
      aspectRatio: ASPECT_RATIO,
      captions: INCLUDE_CAPTIONS ? "on" : "off"
    },
    topic,
    script,
    scenes: cleanedScenes,
    response: finalPayload.response
  };

  console.log("  → Saving JSON artifacts …");
  await writeFile(jsonPath, JSON.stringify(artifact, null, 2), "utf8");
  await writeFile(finalPayloadPath, JSON.stringify(finalPayload, null, 2), "utf8");
  log("artifact saved to", jsonPath);
  log("finalResponse saved to", finalPayloadPath);

  console.log("  → Generating narrated video …");
  console.log(`  → Output: ${voiceVideoPath}`);

  let voiceFinalPath;
  try {
    voiceFinalPath = await assembleVideoFromFinalJsonWithVoiceover(finalPayloadPath, voiceVideoPath, {
      aspectRatio: ASPECT_RATIO,
      includeCaptions: INCLUDE_CAPTIONS
    });
    log("narrated video saved to", voiceFinalPath);
  } catch (error) {
    log("narrated video generation failed", error.message);
    log("json preserved at", finalPayloadPath);
  }

  console.log(`\n${"═".repeat(60)}`);
  if (voiceFinalPath) {
    console.log("  Done. All steps completed successfully.");
    console.log(`  Output folder → ${runDir}`);
    console.log(`  JSON artifact → ${jsonPath}`);
    console.log(`  Video (voiced) → ${voiceFinalPath}`);
  } else {
    console.log("  Done with partial success.");
    console.log(`  Output folder → ${runDir}`);
    console.log(`  JSON saved    → ${jsonPath}`);
    console.log("  Narrated video failed (see error above).");
  }
  console.log(`${"═".repeat(60)}\n`);
}

main().catch((err) => {
  console.error("\n[FATAL]", err.message);
  process.exit(1);
});
