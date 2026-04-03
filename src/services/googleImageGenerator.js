/**
 * googleImageGenerator.js
 * Mirrors imageGenerator.js but uses Google Imagen (via @google/genai)
 * for per-scene image generation.
 */

import { GoogleGenAI } from "@google/genai";
import { config } from "../config.js";

export class GoogleImageGenerator {
  constructor() {
    this.ai = new GoogleGenAI({ apiKey: config.googleAiApiKey });
  }

  async generateImage({ prompt, retries = 2 }) {
    let attempt = 0;
    let lastError;

    while (attempt <= retries) {
      try {
        const response = await this.ai.models.generateImages({
          model: config.googleImageModel,
          prompt: `${prompt}. Style: ${config.imageStyle}.`,
          config: {
            numberOfImages: 1,
            outputMimeType: "image/jpeg",
            aspectRatio: "1:1"
          }
        });

        const imageBytes =
          response.generatedImages?.[0]?.image?.imageBytes;

        if (!imageBytes) {
          throw new Error("Imagen did not return image bytes.");
        }

        // Return as a base64 data URL so the rest of the pipeline
        // (including videoAssembler) handles it identically to OpenAI.
        const imageUrl = `data:image/jpeg;base64,${imageBytes}`;
        return { imageUrl };
      } catch (error) {
        lastError = error;
        attempt += 1;
      }
    }

    throw new Error(
      `Google image generation failed after retries: ${lastError?.message || "Unknown error"}`
    );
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
