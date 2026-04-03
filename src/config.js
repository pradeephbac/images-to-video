import dotenv from "dotenv";

dotenv.config({ override: true });

export const config = {
  port: Number(process.env.PORT || 3000),
  imageStyle: process.env.IMAGE_STYLE || "cinematic composition, rich lighting, cohesive visual tone, high detail",

  // OpenAI
  openAiApiKey: process.env.OPENAI_API_KEY,
  textModel: process.env.OPENAI_TEXT_MODEL || "gpt-4.1-mini",
  imageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-1",

  // Google AI
  googleAiApiKey: process.env.GOOGLE_AI_API_KEY,
  googleTextModel: process.env.GOOGLE_TEXT_MODEL || "gemini-2.5-flash",
  googleImageModel: process.env.GOOGLE_IMAGE_MODEL || "imagen-4.0-generate-001"
};

export function validateConfig() {
  if (!config.openAiApiKey) {
    throw new Error("Missing OPENAI_API_KEY in environment variables.");
  }
}

export function validateGoogleConfig() {
  if (!config.googleAiApiKey) {
    throw new Error("Missing GOOGLE_AI_API_KEY in environment variables.");
  }
}
