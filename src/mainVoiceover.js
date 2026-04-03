import { assembleVideoFromFinalJsonWithVoiceover } from "./services/videoAssemblerFromJson.js";

const args = process.argv.slice(2);

const finalJsonPath = args[0];
const outputVideoPath = args[1];
const aspectRatio = args.find((arg) => ["9:16", "16:9"].includes(arg)) || "9:16";
const captionFlag = args.find((arg) => ["on", "off"].includes(arg));
const transitionsArg = args.find((arg) => arg.startsWith("transitions="));
const transitionDurationArg = args.find((arg) => arg.startsWith("transitionDuration="));
const includeCaptions = captionFlag ? captionFlag === "on" : true;
const ttsProvider = process.env.TTS_PROVIDER || "openai";
const voice = process.env.VOICEOVER_VOICE || (ttsProvider === "openai" ? "nova" : "Samantha");
const speechRate = Number(process.env.VOICEOVER_RATE || (ttsProvider === "openai" ? 1.04 : 165));
const animationStyle = process.env.ANIMATION_STYLE || "auto";
const transitionNames = transitionsArg
  ? transitionsArg.slice("transitions=".length)
  : (process.env.VIDEO_TRANSITIONS || "fade");
const transitionDurationSec = Number(
  transitionDurationArg
    ? transitionDurationArg.slice("transitionDuration=".length)
    : (process.env.VIDEO_TRANSITION_DURATION || 0.8)
);

if (!finalJsonPath || !outputVideoPath) {
  console.error(
    "Usage: node src/mainVoiceover.js <finalJsonPath> <outputVideoPath> [aspectRatio] [captions]"
  );
  console.error(
    "Example: node src/mainVoiceover.js output/run/finalResponse.json output/run/final.mp4 9:16 on"
  );
  process.exit(1);
}

console.log("\nGenerating narrated video from final response JSON...");
console.log(`Input JSON: ${finalJsonPath}`);
console.log(`Output MP4: ${outputVideoPath}`);
console.log(`Aspect ratio: ${aspectRatio}`);
console.log(`Captions: ${includeCaptions ? "on" : "off"}`);
console.log(`TTS Provider: ${ttsProvider}`);
console.log(`Voice: ${voice}`);
console.log(`Speech rate: ${speechRate}`);
console.log(`Transitions: ${transitionNames || "none"}`);
console.log(`Transition duration: ${transitionDurationSec}`);
console.log(`Animation style: ${animationStyle}`);

assembleVideoFromFinalJsonWithVoiceover(finalJsonPath, outputVideoPath, {
  aspectRatio,
  includeCaptions,
  ttsProvider,
  voice,
  speechRate,
  transitionNames,
  transitionDurationSec,
  animationStyle
})
  .then((videoPath) => {
    console.log(`\nDone. Narrated video saved to: ${videoPath}\n`);
  })
  .catch((error) => {
    console.error(`\n[FATAL] ${error.message}`);
    process.exit(1);
  });
