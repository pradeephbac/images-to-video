export function formatFinalResponse(scenesWithImages) {
  return {
    response: scenesWithImages.map((scene) => ({
      phrase: scene.phrase,
      imageUrl: scene.imageUrl
    }))
  };
}
