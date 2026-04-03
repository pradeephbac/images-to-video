import { z } from "zod";

const sceneSchema = z.object({
  phrase: z.string().min(3),
  imagePrompt: z.string().min(10)
});

const scenesSchema = z.array(sceneSchema).min(4).max(5);

function normalizeText(input) {
  return input.replace(/\s+/g, " ").trim();
}

export function processScenes(rawScenes) {
  const parsed = scenesSchema.safeParse(rawScenes);
  if (!parsed.success) {
    throw new Error(`Scene validation failed: ${parsed.error.message}`);
  }

  return parsed.data.map((scene, index) => ({
    id: index + 1,
    phrase: normalizeText(scene.phrase),
    imagePrompt: normalizeText(scene.imagePrompt)
  }));
}
