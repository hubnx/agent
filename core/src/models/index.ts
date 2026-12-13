// The model layer's public surface. The agent loop imports from here and nowhere deeper.
export * from "./types.ts";
export { anthropicProvider, type AnthropicSettings } from "./anthropic.ts";
export { openAICompatibleProvider, type OpenAICompatibleSettings } from "./openai-compatible.ts";
export { openAIResponsesProvider, type OpenAIResponsesSettings } from "./openai-responses.ts";
export { openAICompatiblePresets, type OpenAICompatiblePresetName } from "./openai-compatible-presets.ts";
export { credentialNeeded, isModelRoute, modelRoutes, providerFor, routeName, routePayer, staysOnThisComputer, type ModelRoute, type RouteCredential } from "./routes.ts";
export { chatGPTSession, chatGptUsagePage, newHostId, signInWithChatGPT, signOutOfChatGPT, type ChatGPTCredential } from "./chatgpt-sign-in.ts";
export { callCost, costFromPrice, reminderCostUsd, type CallCost } from "./cost.ts";
export { modelPrices, priceOn, searchPrices, type ModelPrice, type TokenPrices } from "./prices.ts";
export { contextWindowOf } from "./context-windows.ts";
export { contextTokensFor, downloadMinutes, firstLocalModel, isAppleSilicon, keyedChoices, localModelFor, localModelsFitting, lowestCostModel, planModel, startingTier, type KeyedChoice, type LocalModel, type ModelTier, type TierChoice } from "./choices.ts";
export { contextModelName, ollamaModels, ollamaPlace, pullOllamaModel, ollamaModelSizes, deleteOllamaModel, withOllamaContext } from "./ollama.ts";
export { lmStudioModels, usableLmStudioModels, withLmStudioContext, type LmStudioModel } from "./lm-studio.ts";
export { knownWithoutGraphicsChip, noteLocalSpeed, readLocalSpeeds, slowReplySeconds, slowReplySecondsUnplaced, strongerQuickHere, withLocalSpeed, type LocalSpeeds, type Place, type SpeedSample } from "./local-speed.ts";
export { openRouterCatalog, type CatalogModel } from "./openrouter.ts";
export { cannotSeePicturesWords, pictureRefusal, seesPictures, type PictureSight } from "./sees-pictures.ts";
export { chatGPTPlanModels, type PlanModel } from "./chatgpt-models.ts";
export type { WebSource } from "./types.ts";
