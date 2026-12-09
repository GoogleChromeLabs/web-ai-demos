# Collection of client-side AI demos

This repository contains demos related to client-side (in-browser) AI.

## List of demos

Some of these demos use [Chrome built-in AI](https://developer.chrome.com/docs/ai/built-in). 
Others showcase generic client-side AI using Transformers.js or Google's Gemma model through MediaPipe.

- `weather-ai`: Uses Chrome's built-in Prompt API to generate a human-readable description of the weather from structured weather data provided by the OpenWeatherMap API.
- `prompt-api-playground`: Showcases Chrome's built-in experimental Prompt API.
- `summarization-api-playground`: Showcases Chrome's built-in experimental Summarization API.
- `speech-api-playground`: Showcases the Web Speech API for continuous speech recognition, interim results, and local on-device models.
- `semantic-embedder-multilingual-search`: Uses Chrome Canary's experimental SemanticEmbedder API to search a Spanish document with queries written in other languages, without translating the text.
- `wikipedia-spam-detector`: Runs three decisions (spam, edit type, and tone) on live edits to the English Wikipedia with the proposed Decisions API, using the `built-in-ai-task-apis-polyfills` DecisionModel polyfill, and compares running them in parallel, in sequence, or as one schema.
- `declarative-partial-update-prompt-api`: Writes a city guide with five concurrent Prompt API sessions through `easy-language-model` and streams each answer into its card out of order with the streaming HTML insertion methods, falling back to `html-setters-polyfill`.
- `prompt-api-date-range-picker`: A date range picker that understands phrases like "Last 3 Fridays" or "Weekends since October". The Prompt API describes each phrase as JSON constrained by a schema, and the page works out the matching days from it.
- `prompt-api-tool-use-stocks`: Answers questions like "What's Apple's stock doing today?" with Prompt API tool use. The model looks up the ticker symbol, then fetches quotes from a public Google Sheet that calls `GOOGLEFINANCE()`, and every tool call is logged as it happens.
- `perf-client-side-gemma-worker`: Showcases web performance/UX tips for client-side Gen AI, based on a web worker. Uses an LLM (Google's Gemma 2) through MediaPipe.
- `right-click-for-superpowers`: Shows how to add utility to a webpage utilizing an LLM (Google's Gemma 2B) to perform common useful tasks like summarisation, translation, or defining words or phrases in a manner that is then easier to understand.
- `product-reviews`: Includes client-side sentiment analysis, toxicity, and rating assesment of a product review. Showcased at I/O 2024. Uses an LLM (Google's Gemma 2B) through MediaPipe, and toxicity models from Transformers.js.
- `gemini-node-sse`: Shows how to use Server Sent Events (SSE) to stream content from Gemini, using Node.js and the Google AI SDK for JavaScript to a web application.
