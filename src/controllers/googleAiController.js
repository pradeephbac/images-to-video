/**
 * googleAiController.js
 * Mirrors aiController.js but uses Google Gemini (via @google/genai)
 * for topic, script, and scene generation.
 */

import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { config } from "../config.js";

const topicSchema = z.object({
  topic: z.string().min(8)
});

const scriptSchema = z.object({
  script: z.string().min(120).max(1200)
});

const scenesSchema = z.object({
  scenes: z
    .array(
      z.object({
        phrase: z.string().min(5),
        imagePrompt: z.string().min(20)
      })
    )
    .min(4)
    .max(5)
});

function cleanJsonResponse(content) {
  if (!content) return "";
  const trimmed = content.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }
  return trimmed;
}

export class GoogleAiController {
  constructor() {
    this.ai = new GoogleGenAI({ apiKey: config.googleAiApiKey });
  }

  async requestJson({ systemPrompt, userPrompt, schema }) {
    const response = await this.ai.models.generateContent({
      model: config.googleTextModel,
      contents: `${systemPrompt}\n\n${userPrompt}`,
      config: {
        responseMimeType: "application/json",
        temperature: 0.9
      }
    });

    const rawText = response.text ?? response.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const jsonText = cleanJsonResponse(rawText);

    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error(`Gemini returned non-JSON output: ${jsonText.slice(0, 200)}`);
    }

    const result = schema.safeParse(parsed);
    if (!result.success) {
      throw new Error(`Invalid JSON structure from Gemini: ${result.error.message}`);
    }

    return result.data;
  }

  async generateTopic() {
    return this.requestJson({
      systemPrompt:
        "You generate ONLY valid JSON. Create viral short-form video topics for TikTok, Reels, and Shorts.",
      userPrompt:
        'Return JSON with exactly one field: {"topic": "..."}. Topic must be punchy, curiosity-driven, and globally understandable.',
      schema: topicSchema
    });
  }

  async generateScript({ topic, tone }) {
    return this.requestJson({
      systemPrompt:
        "You are a short-form video copywriter. Return ONLY valid JSON.",
      userPrompt: `Write a ${tone} script for topic: "${topic}".\nConstraints:\n- 50-70 seconds spoken length\n- 120-160 words\n- hook in first sentence\n- fast-paced and engaging\nReturn JSON exactly like: {"script":"..."}`,
      schema: scriptSchema
    });
  }

  async generateScenes({ topic, script }) {
    return this.requestJson({
      systemPrompt:
        "You convert scripts into cinematic scene plans. Return ONLY valid JSON.",
      userPrompt: `Break this short-form script into 4 or 5 scenes.\nTopic: ${topic}\nScript: ${script}\nVisual style: ${config.imageStyle}\nRequirements:\n- each scene represents roughly 10-15 seconds\n- each scene is visually distinct but tone-consistent\n- phrase should be concise narration line\n- imagePrompt should be detailed and production-ready\nReturn JSON exactly like: {"scenes":[{"phrase":"...","imagePrompt":"..."}]}`,
      schema: scenesSchema
    });
  }
}
