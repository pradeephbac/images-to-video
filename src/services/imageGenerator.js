import OpenAI from "openai";
import { config } from "../config.js";

export class ImageGenerator {
  constructor() {
    this.client = new OpenAI({ apiKey: config.openAiApiKey });
  }

  async generateImage({ prompt, retries = 2 }) {
    let attempt = 0;
    let lastError;

    while (attempt <= retries) {
      try {
        const result = await this.client.images.generate({
          model: config.imageModel,
          prompt: `${prompt}. Style: ${config.imageStyle}. 1024x1024 composition.`,
          size: "1024x1024"
        });

        const imageUrl = result.data?.[0]?.url;
        const imageBase64 = result.data?.[0]?.b64_json;

        if (imageUrl) {
          return { imageUrl };
        }

        if (imageBase64) {
          return { imageUrl: `data:image/png;base64,${imageBase64}` };
        }

        if (!imageUrl && !imageBase64) {
          throw new Error("Image API did not return an image URL.");
        }
      } catch (error) {
        lastError = error;
        attempt += 1;
      }
    }

    throw new Error(`Image generation failed after retries: ${lastError?.message || "Unknown error"}`);
  }

  async generateImagesForScenes(scenes) {
    const output = [];

    for (const scene of scenes) {
      const image = await this.generateImage({ prompt: scene.imagePrompt });
      output.push({
        id: scene.id,
        phrase: scene.phrase,
        imagePrompt: scene.imagePrompt,
        imageUrl: image.imageUrl
      });
    }

    return output;
  }
}
