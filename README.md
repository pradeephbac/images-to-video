# AI Short Video Content Generator

Node.js service that generates short-form video content with OpenAI:

1. Generates a viral topic
2. Writes a 50-70 second script
3. Splits script into 4-5 scenes
4. Generates one image per scene
5. Returns final structured JSON for video assembly

## Tech

- Node.js
- Express
- OpenAI API
- Zod validation

## Setup

1. Install dependencies:

```bash
npm install
```

2. Copy environment file:

```bash
cp .env.example .env
```

3. Set your key in `.env`:

```env
OPENAI_API_KEY=your_openai_api_key_here
PORT=3000
OPENAI_TEXT_MODEL=gpt-4.1-mini
OPENAI_IMAGE_MODEL=gpt-image-1
IMAGE_STYLE=cinematic composition, rich lighting, cohesive visual tone, high detail
```

To switch visual styles (without code changes), update `IMAGE_STYLE` in `.env`.
Examples:
- `hand-drawn pencil sketch, monochrome, paper texture`
- `2D cartoon, bold outlines, flat vibrant colors`
- `watercolor illustration, soft brush strokes, pastel palette`

4. Run:

```bash
npm run dev
```

## Run unit tests

```bash
npm test
```

## Google local workflows

Run text generation only (no image/video):

```bash
npm run textonly
```

Run full Google workflow (text + images + video):

```bash
npm run textandimage
```

Each run creates a unique folder under `output/` with staged artifacts.

- `textonly` includes:
  - `topic.json`
  - `script.json`
  - `rawScenes.json`
  - `cleanedScenes.json`
  - `textPayload.json`
- `textandimage` includes all above plus:
  - `scenesWithImages.json`
  - `finalResponse.json`
  - `artifact.json`
  - `final.mp4` (when video succeeds)

JSON files are saved before video assembly, so text/image artifacts are preserved even if video generation fails.

## Build narrated video from finalResponse.json

Use the standalone command to generate a voice-over video from an existing final response JSON:

```bash
npm run voiceover -- <finalJsonPath> <outputVideoPath>
```

Optional transition controls:

```bash
npm run voiceover -- <finalJsonPath> <outputVideoPath> 9:16 on transitions=fade,slideleft transitionDuration=0.5
```

- `transitions`: comma-separated ffmpeg xfade transition names (example: `fade`, `slideleft`, `slideright`, `wipeleft`)
- `transitionDuration`: seconds for each transition overlap

Example:

```bash
npm run voiceover -- output/google-2026-04-01T23-59-06-701Z/finalResponse.json output/google-2026-04-01T23-59-06-701Z/final.mp4
```

This creates per-scene narration audio and stitches images + voice-over into one MP4.

## API

### Health check

`GET /health`

### Generate short video content

`POST /api/generate`

Body (optional):

```json
{
  "tone": "storytelling"
}
```

Allowed tone values:
- `storytelling`
- `educational`

## Response shape

```json
{
  "topic": "string",
  "script": "string",
  "scenes": [
    {
      "id": 1,
      "phrase": "string",
      "imagePrompt": "string"
    }
  ],
  "response": [
    {
      "phrase": "scene narration",
      "imageUrl": "https://..."
    }
  ]
}
```

## Notes

- Scene count is validated to 4-5.
- AI Controller enforces JSON-only outputs and schema validation.
- Image generation retries automatically on transient failures.
- Images are requested as cinematic 1024x1024.
