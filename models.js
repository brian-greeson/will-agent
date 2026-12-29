import { createModels, createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

const baseUrl = "http://127.0.0.1:11434/v1";

export const model = {
  id: "qwen3.5:latest",
  name: "Qwen 3.5 9B",
  api: "openai-completions",
  provider: "ollama",
  baseUrl,
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 4096,
  maxTokens: 2048
};

export const models = createModels();
models.setProvider(createProvider({
  id: model.provider,
  name: "Ollama",
  baseUrl,
  auth: { apiKey: { name: "Ollama", resolve: async () => ({ auth: { apiKey: "ollama" } }) } },
  models: [model],
  api: openAICompletionsApi()
}));
