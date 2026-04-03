import test from "node:test";
import assert from "node:assert/strict";
import { processScenes } from "../src/processors/sceneProcessor.js";
import { formatFinalResponse } from "../src/formatters/responseFormatter.js";

test("processScenes normalizes text and assigns sequential ids", () => {
  const rawScenes = Array.from({ length: 4 }, (_, index) => ({
    phrase: `  Scene   ${index + 1} narration   text  `,
    imagePrompt: `  Cinematic   visual prompt for scene ${index + 1} with rich lighting and detail  `
  }));

  const result = processScenes(rawScenes);

  assert.equal(result.length, 4);
  assert.deepEqual(
    result.map((scene) => scene.id),
    [1, 2, 3, 4]
  );
  assert.equal(result[0].phrase, "Scene 1 narration text");
  assert.equal(
    result[0].imagePrompt,
    "Cinematic visual prompt for scene 1 with rich lighting and detail"
  );
});

test("processScenes throws when scene count is outside 4-5", () => {
  const tooFewScenes = [
    {
      phrase: "Short phrase",
      imagePrompt: "Detailed cinematic scene prompt with dramatic lighting"
    }
  ];

  assert.throws(
    () => processScenes(tooFewScenes),
    /Scene validation failed/
  );
});

test("formatFinalResponse returns phrase + imageUrl only", () => {
  const scenesWithImages = [
    {
      id: 1,
      phrase: "Hook line",
      imagePrompt: "Unused prompt",
      imageUrl: "https://example.com/1.png"
    },
    {
      id: 2,
      phrase: "Second line",
      imagePrompt: "Unused prompt",
      imageUrl: "https://example.com/2.png"
    }
  ];

  const result = formatFinalResponse(scenesWithImages);

  assert.deepEqual(result, {
    response: [
      { phrase: "Hook line", imageUrl: "https://example.com/1.png" },
      { phrase: "Second line", imageUrl: "https://example.com/2.png" }
    ]
  });
});
