import { AiController } from "../controllers/aiController.js";
import { processScenes } from "../processors/sceneProcessor.js";
import { ImageGenerator } from "../services/imageGenerator.js";
import { formatFinalResponse } from "../formatters/responseFormatter.js";

const aiController = new AiController();
const imageGenerator = new ImageGenerator();

export async function generateVideoContent({ tone = "storytelling" } = {}) {
  const validTone = ["storytelling", "educational"].includes(tone)
    ? tone
    : "storytelling";

  const { topic } = await aiController.generateTopic();
  const { script } = await aiController.generateScript({ topic, tone: validTone });
  const { scenes } = await aiController.generateScenes({ topic, script });

  const cleanedScenes = processScenes(scenes);
  const scenesWithImages = await imageGenerator.generateImagesForScenes(cleanedScenes);
  const finalPayload = formatFinalResponse(scenesWithImages);

  return {
    topic,
    script,
    scenes: cleanedScenes,
    ...finalPayload
  };
}
