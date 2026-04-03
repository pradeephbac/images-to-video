import { GoogleAiController } from "../controllers/googleAiController.js";
import { processScenes } from "../processors/sceneProcessor.js";
import { GoogleImageGenerator } from "../services/googleImageGenerator.js";
import { formatFinalResponse } from "../formatters/responseFormatter.js";

const googleAiController = new GoogleAiController();
const googleImageGenerator = new GoogleImageGenerator();

export async function generateVideoContentGoogle({ tone = "storytelling" } = {}) {
  const validTone = ["storytelling", "educational"].includes(tone)
    ? tone
    : "storytelling";

  const { topic } = await googleAiController.generateTopic();
  const { script } = await googleAiController.generateScript({ topic, tone: validTone });
  const { scenes } = await googleAiController.generateScenes({ topic, script });

  const cleanedScenes = processScenes(scenes);
  const scenesWithImages = await googleImageGenerator.generateImagesForScenes(cleanedScenes);
  const finalPayload = formatFinalResponse(scenesWithImages);

  return {
    topic,
    script,
    scenes: cleanedScenes,
    ...finalPayload
  };
}
