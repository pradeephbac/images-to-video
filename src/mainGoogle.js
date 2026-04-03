/**
 * Local runner — Google AI edition (Gemini + Imagen)
 * Usage:  node src/mainGoogle.js [mode] [tone] [aspectRatio] [captions]
 *         node src/mainGoogle.js textonly
 *         node src/mainGoogle.js textandimage storytelling 9:16 on
 *         node src/mainGoogle.js textandimage educational 16:9 off
 */

import "dotenv/config";
import path from "path";
import { mkdir, writeFile } from "fs/promises";
import { GoogleAiController } from "./controllers/googleAiController.js";
import { processScenes } from "./processors/sceneProcessor.js";
import { GoogleImageGenerator } from "./services/googleImageGenerator.js";
import { formatFinalResponse } from "./formatters/responseFormatter.js";
import { assembleVideoFromFinalJsonWithVoiceover } from "./services/videoAssemblerFromJson.js";
import { validateGoogleConfig } from "./config.js";

validateGoogleConfig();

const cliArgs = process.argv.slice(2);

const MODE = cliArgs.find((arg) => ["textonly", "textandimage"].includes(arg)) || "textandimage";
const TONE = cliArgs.find((arg) => ["storytelling", "educational"].includes(arg)) || "storytelling";
const ASPECT_RATIO = cliArgs.find((arg) => ["9:16", "16:9"].includes(arg))
  || (process.env.VIDEO_ASPECT_RATIO === "16:9" ? "16:9" : "9:16");
const CAPTION_FLAG = cliArgs.find((arg) => ["on", "off"].includes(arg));
const INCLUDE_CAPTIONS = CAPTION_FLAG
  ? CAPTION_FLAG === "on"
  : process.env.VIDEO_CAPTIONS !== "off";
const SEP = "─".repeat(60);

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

async function main() {
  console.log(`\n${"═".repeat(60)}`);
  console.log(`  AI Short Video Generator — Google AI (Gemini + Imagen)`);
  console.log(`  Mode: ${MODE}`);
  console.log(`  Tone: ${TONE}`);
  console.log(`  Aspect Ratio: ${ASPECT_RATIO}`);
  console.log(`  Captions: ${INCLUDE_CAPTIONS ? "on" : "off"}`);
  console.log(`${"═".repeat(60)}`);

  const aiController = new GoogleAiController();
  const outputRoot = path.resolve("output");
  await mkdir(outputRoot, { recursive: true });

  const runBaseName = buildRunBaseName("google");
  const runDir = path.join(outputRoot, runBaseName);
  await mkdir(runDir, { recursive: true });

  log("run directory", runDir);

  // Step 1 — Topic
  step("1 / 6  Generate Topic  [Gemini]");
  const { topic } = await aiController.generateTopic();
  log("topic", topic);

  // Step 2 — Script
  step("2 / 6  Generate Script  [Gemini]");
  const { script } = await aiController.generateScript({ topic, tone: TONE });
  log("script", script);
  log("word count", script.split(/\s+/).length);

  // Step 3 — Scene breakdown
  step("3 / 6  Break into Scenes (raw from Gemini)");
  const { scenes: rawScenes } = await aiController.generateScenes({ topic, script });
  log("rawScenes", rawScenes);

  // Step 4 — Process / validate scenes
  step("4 / 6  Process & Validate Scenes");
  const cleanedScenes = processScenes(rawScenes);
  log("cleanedScenes", cleanedScenes);

  step("5 / 6  Save Text Artifacts");
  const topicPath = path.join(runDir, "topic.json");
  const scriptPath = path.join(runDir, "script.json");
  const rawScenesPath = path.join(runDir, "rawScenes.json");
  const cleanedScenesPath = path.join(runDir, "cleanedScenes.json");
  const textPayloadPath = path.join(runDir, "textPayload.json");

  await writeFile(topicPath, JSON.stringify({ topic }, null, 2), "utf8");
  await writeFile(scriptPath, JSON.stringify({ script }, null, 2), "utf8");
  await writeFile(rawScenesPath, JSON.stringify(rawScenes, null, 2), "utf8");
  await writeFile(cleanedScenesPath, JSON.stringify(cleanedScenes, null, 2), "utf8");
  await writeFile(
    textPayloadPath,
    JSON.stringify(
      {
        meta: {
          provider: "google",
          mode: "textonly",
          generatedAt: new Date().toISOString(),
          tone: TONE,
          aspectRatio: ASPECT_RATIO,
          captions: INCLUDE_CAPTIONS ? "on" : "off"
        },
        topic,
        script,
        rawScenes,
        cleanedScenes
      },
      null,
      2
    ),
    "utf8"
  );

  log("saved", topicPath);
  log("saved", scriptPath);
  log("saved", rawScenesPath);
  log("saved", cleanedScenesPath);
  log("saved", textPayloadPath);

  if (MODE === "textonly") {
    console.log(`\n${"═".repeat(60)}`);
    console.log("  Done. Text-only workflow completed.");
    console.log(`  Output folder → ${runDir}`);
    console.log(`${"═".repeat(60)}\n`);
    return;
  }

  const imageGenerator = new GoogleImageGenerator();

  // Step 5 — Image generation
  step("5 / 6  Generate Images (1 per scene)  [Imagen]");
  const scenesWithImages = [];

  for (const scene of cleanedScenes) {
    console.log(`\n  → Generating image for scene ${scene.id} …`);
    const image = await imageGenerator.generateImage({ prompt: scene.imagePrompt });
    const result = { ...scene, imageUrl: image.imageUrl };
    log(`scene ${scene.id} result`, {
      id: result.id,
      phrase: result.phrase,
      imageUrl: result.imageUrl.slice(0, 60) + "…  [base64 truncated]"
    });
    scenesWithImages.push(result);
  }

  // Final — Formatted output
  console.log(`\n${"═".repeat(60)}`);
  console.log("  FINAL RESPONSE");
  console.log(`${"═".repeat(60)}`);
  const finalPayload = formatFinalResponse(scenesWithImages);
  log("topic", topic);
  log("script", script);
  log(
    "response (phrase + imageUrl preview per scene)",
    finalPayload.response.map((s) => ({
      phrase: s.phrase,
      imageUrl: s.imageUrl.slice(0, 60) + "…"
    }))
  );

  const scenesWithImagesPath = path.join(runDir, "scenesWithImages.json");
  const finalPayloadPath = path.join(runDir, "finalResponse.json");
  await writeFile(scenesWithImagesPath, JSON.stringify(scenesWithImages, null, 2), "utf8");
  await writeFile(finalPayloadPath, JSON.stringify(finalPayload, null, 2), "utf8");
  log("saved", scenesWithImagesPath);
  log("saved", finalPayloadPath);

  // Step 6 — Save JSON + Generate Narrated Video  [TTS + ffmpeg]
  step("6 / 6  Save JSON + Generate Narrated Video  [TTS + ffmpeg]");
  const jsonPath = path.join(runDir, "artifact.json");
  const voiceVideoPath = path.join(runDir, "final.mp4");

  const artifact = {
    meta: {
      provider: "google",
      mode: MODE,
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

  console.log("  → Saving JSON first …");
  await writeFile(jsonPath, JSON.stringify(artifact, null, 2), "utf8");
  log("json saved to", jsonPath);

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
