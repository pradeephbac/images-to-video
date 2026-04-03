import express from "express";
import { config, validateConfig } from "./config.js";
import { generateVideoContent } from "./pipeline/generateVideoContent.js";

validateConfig();

const app = express();
app.use(express.json());

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/generate", async (req, res) => {
  try {
    const tone = req.body?.tone || "storytelling";
    const data = await generateVideoContent({ tone });

    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: "Generation failed",
      message: error.message
    });
  }
});

app.listen(config.port, () => {
  console.log(`AI Short Video Content Generator listening on port ${config.port}`);
});
