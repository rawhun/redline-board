import { z } from "zod";
import { requestPublicGateway } from "./gateway-egress.js";

const secret = z.string().trim().min(1).max(8192).regex(/^[!-~]+$/);
const optionalSecret = secret.optional().or(z.literal("").transform(() => undefined));
const url = z.string().trim().max(500).url();
export const modelId = z.string().min(1).max(240).regex(/^[\w.:/@~-]+$/);

export const connectionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("gateway"), baseUrl: url, apiKey: optionalSecret,
    authScheme: z.enum(["bearer", "api-key", "x-api-key", "none"]) }).strict(),
  z.object({ type: z.literal("bedrock"), region: z.string().max(32).regex(/^[a-z]{2,3}(?:-[a-z]+)+-\d+$/),
    accessKeyId: z.string().regex(/^[A-Z0-9]{16,128}$/), secretAccessKey: secret, sessionToken: optionalSecret }).strict(),
  z.object({ type: z.literal("vertex"), project: z.string().regex(/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[1-9]\d{5,19})$/),
    location: z.string().max(32).regex(/^(?:global|[a-z]+(?:-[a-z]+)+\d+)$/), accessToken: secret }).strict(),
  z.object({ type: z.literal("foundry"), baseUrl: url, apiKey: secret,
    deployment: z.string().max(128).regex(/^[\w.-]*$/).optional() }).strict(),
]).superRefine((connection, ctx) => {
  if (connection.type === "gateway" && connection.authScheme !== "none" && !connection.apiKey) {
    ctx.addIssue({ code: "custom", path: ["apiKey"], message: "This auth scheme requires an API key." });
  }
});

export class ProviderError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

const gatewayPaths = new Map([
  ["ai-gateway.vercel.sh", "/v1"],
  ["openrouter.ai", "/api/v1"],
  ["api.openai.com", "/v1"],
]);
const freeModelBase = "https://freemodel.in/v1";
// shortcut: sync the documented FreeModel plan IDs at https://freemodel.in/docs/free-plan until the API returns plan eligibility.
const freeModelPlan = new Set([
  "gpt-6-luna", "claude-haiku-5.5", "gpt-6.2-astra", "grok-4.6", "grok-4.7", "glm-5.3-flash", "deepseek-v4.1-flash-1017",
]);
const foundryHost = /^[a-z0-9][a-z0-9-]*\.(?:services\.ai|openai|cognitiveservices)\.azure\.com$/;
const dnsHostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const privateHostname = /\.(?:localhost|local|internal|test|invalid|example|onion|home\.arpa)$/;

function openAiEndpoint(connection) {
  const endpoint = new URL(connection.baseUrl);
  const { hostname, port, origin, protocol } = endpoint;
  const path = endpoint.pathname.replace(/\/+$/, "");
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !/^\/[\w./~-]*$/.test(endpoint.pathname) || path.includes("//")) {
    throw new ProviderError("Use a provider base URL without credentials, query parameters or a fragment.", 400);
  }

  if (connection.type === "foundry") {
    if (protocol !== "https:" || port || !foundryHost.test(hostname) || (path && path !== "/openai/v1")) {
      throw new ProviderError("Use your Microsoft Foundry resource URL or its /openai/v1 endpoint.", 400);
    }
    return { baseUrl: origin + "/openai/v1", headers: { "api-key": connection.apiKey }, maxKey: "max_completion_tokens" };
  }

  const local = process.env.NODE_ENV !== "production" && !process.env.VERCEL &&
    protocol === "http:" && hostname === "127.0.0.1" && port &&
    origin === process.env.GATEWAY_DEV_ORIGIN;
  const knownPath = gatewayPaths.get(hostname);
  if (!local) {
    if (protocol !== "https:" || port) {
      throw new ProviderError("Use a public HTTPS Gateway URL on port 443.", 400);
    }
    if (hostname.length > 253 || !dnsHostname.test(hostname) || privateHostname.test(hostname)) {
      throw new ProviderError("Use a public Gateway hostname. Local and private addresses are unavailable on hosted deployments.", 400);
    }
    const configured = (process.env.GATEWAY_ALLOWED_HOSTS ?? "").split(",")
      .map((host) => host.trim().toLowerCase()).filter(Boolean);
    if (!knownPath && configured.length && !configured.includes(hostname)) {
      throw new ProviderError("This deployment limits custom Gateway hostnames. Choose an approved Gateway or ask the operator to add yours.", 400);
    }
  }
  if (knownPath && path && path !== knownPath) {
    throw new ProviderError("Use the supported Gateway base URL for this hostname.", 400);
  }
  const baseUrl = origin + (knownPath ?? path);
  if (baseUrl === freeModelBase && (!connection.apiKey || !["bearer", "x-api-key"].includes(connection.authScheme))) {
    throw new ProviderError("FreeModel requires an API key with the Bearer or x-api-key auth scheme.", 400);
  }
  const headers = new Headers();
  if (connection.authScheme === "bearer") headers.set("Authorization", "Bearer " + connection.apiKey);
  else if (connection.authScheme !== "none") headers.set(connection.authScheme, connection.apiKey);
  return { baseUrl, headers, pinned: !knownPath && !local,
    maxKey: hostname === "api.openai.com" || hostname === "openrouter.ai" ? "max_completion_tokens" : "max_tokens" };
}

function upstreamFailure(status) {
  if (status === 402) return new ProviderError("The provider reported that this key or account is out of tokens or credits.", 402);
  if (status === 401 || status === 403) return new ProviderError("The provider rejected the credentials or required permissions.", 403);
  if (status === 429) return new ProviderError("The provider’s quota or rate limit was reached.", 429);
  if (status === 404) return new ProviderError("The provider could not find that endpoint or model.");
  return new ProviderError("The provider could not complete the request.");
}

async function providerCall(signal, operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal?.aborted || ["AbortError", "TimeoutError"].includes(error?.name)) {
      throw new ProviderError("The provider request timed out or was cancelled.", 504);
    }
    if (error?.code === "GATEWAY_PRIVATE") throw new ProviderError("The Gateway hostname resolves to a private or reserved address. Use a public HTTPS endpoint.", 400);
    if (error?.code === "GATEWAY_DNS") throw new ProviderError("The Gateway hostname could not be resolved. Check your public API base URL.", 400);
    throw upstreamFailure(error?.$metadata?.httpStatusCode);
  }
}

async function request(url, headers, signal, body, pinned = false) {
  const init = {
    method: body ? "POST" : "GET",
    headers: body ? { ...Object.fromEntries(new Headers(headers)), "Content-Type": "application/json" } : headers,
    body: body && JSON.stringify(body),
    signal,
  };
  const response = pinned ? await requestPublicGateway(url, { ...init, headers: Object.fromEntries(new Headers(init.headers)) }) : await fetch(url, {
    ...init,
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status >= 300 && response.status < 400) {
      throw new ProviderError("The Gateway redirected this request. Enter the final HTTPS API base URL.", 400);
    }
    throw upstreamFailure(response.status);
  }
  return response;
}

async function readJson(response) {
  if (!response.body) throw new ProviderError("The provider returned an empty response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > 2 * 1024 * 1024) {
      await reader.cancel().catch(() => {});
      throw new ProviderError("The provider returned an oversized response.");
    }
    text += decoder.decode(part.value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new ProviderError("The provider returned malformed JSON.");
  }
}

function awsOptions({ region, accessKeyId, secretAccessKey, sessionToken }) {
  return { region, credentials: { accessKeyId, secretAccessKey, sessionToken }, maxAttempts: 1 };
}

function foundationModels(client, ListFoundationModelsCommand, signal) {
  return client.send(new ListFoundationModelsCommand({ byInferenceType: "ON_DEMAND", byOutputModality: "TEXT" }),
    { abortSignal: signal });
}

function vertexOrigin(location) {
  return location === "global" ? "https://aiplatform.googleapis.com" : `https://${location}-aiplatform.googleapis.com`;
}

function vertexHeaders({ accessToken, project }) {
  return { Authorization: "Bearer " + accessToken, "x-goog-user-project": project };
}

function vertexCatalog(connection, signal, size, token) {
  const location = connection.location === "global" ? "us-central1" : connection.location;
  const query = new URLSearchParams({ pageSize: String(size) });
  if (token) query.set("pageToken", token);
  return request(`${vertexOrigin(location)}/v1beta1/publishers/google/models?${query}`, vertexHeaders(connection), signal);
}

export async function checkHealth(connection, signal = AbortSignal.timeout(10_000)) {
  return providerCall(signal, async () => {
    const started = performance.now();
    if (connection.type === "bedrock") {
      const { BedrockClient, ListFoundationModelsCommand } = await import("@aws-sdk/client-bedrock");
      const client = new BedrockClient(awsOptions(connection));
      try {
        await foundationModels(client, ListFoundationModelsCommand, signal);
      } finally {
        client.destroy();
      }
    } else if (connection.type === "vertex") {
      const response = await vertexCatalog(connection, signal, 1);
      await response.body?.cancel().catch(() => {});
    } else {
      const endpoint = openAiEndpoint(connection);
      if (endpoint.baseUrl === freeModelBase) {
        const estimate = await readJson(await request(endpoint.baseUrl + "/messages/count_tokens", endpoint.headers, signal, {
          model: "gpt-6-luna", messages: [{ role: "user", content: "Connection test" }],
        }, endpoint.pinned));
        if (!Number.isSafeInteger(estimate?.input_tokens) || estimate.input_tokens < 0) {
          throw new ProviderError("FreeModel returned an invalid token-count response.");
        }
      } else {
        const response = await openAiCatalog(endpoint, signal, true);
        await response.body?.cancel().catch(() => {});
      }
    }
    return { latencyMs: Math.round(performance.now() - started) };
  });
}

function openAiCatalog({ baseUrl, headers, pinned }, signal, probe = false) {
  let path = "/models";
  if (baseUrl === "https://ai-gateway.vercel.sh/v1") {
    path = probe ? "/credits" : "/models?include_availability";
  } else if (probe && baseUrl === "https://openrouter.ai/api/v1") {
    path = "/key";
  }
  return request(baseUrl + path, headers, signal, undefined, pinned);
}

function pricingFlag({ free, pricing }) {
  if (typeof free === "boolean") return free;
  const prices = [pricing?.prompt ?? pricing?.input, pricing?.completion ?? pricing?.output, pricing?.request ?? 0];
  const numbers = prices.map((price) => typeof price === "number" || (typeof price === "string" && price.trim()) ? Number(price) : NaN);
  if (numbers.some((number) => Number.isFinite(number) && number > 0)) return false;
  return numbers.every((number) => number === 0) ? true : null;
}

const nonChatModel = /(?:^|[/._-])(?:embed(?:dings?)?|rerank(?:er)?|tts|whisper|moderation|realtime|dall-e|gpt-image|sora)(?=$|[/._:-])/i;
const notTextGeneration = ({ id, type, architecture, modalities, capabilities, supported_parameters }) => {
  const input = architecture?.input_modalities ?? modalities?.input ?? capabilities?.input_modalities;
  const output = architecture?.output_modalities ?? modalities?.output ?? capabilities?.output_modalities;
  const toolOnly = Array.isArray(supported_parameters) && supported_parameters.length > 0 &&
    supported_parameters.every((name) => name === "tools" || name === "tool_choice");
  return toolOnly || (Array.isArray(input) && !input.includes("text")) ||
    (Array.isArray(output) && !output.includes("text")) ||
    (typeof type === "string" && /^(?:embeddings?|rerank(?:ing)?|image|video|audio|speech|moderation|realtime|decision|extraction)$/i.test(type)) ||
    nonChatModel.test(id);
};

async function awsCatalog(connection, signal) {
  const { BedrockClient, ListFoundationModelsCommand, ListInferenceProfilesCommand } = await import("@aws-sdk/client-bedrock");
  const client = new BedrockClient(awsOptions(connection));
  try {
    const profiles = async () => {
      const models = [];
      let nextToken;
      for (let i = 0; i < 4; i++) {
        const page = await client.send(new ListInferenceProfilesCommand({ maxResults: 100, nextToken }),
          { abortSignal: signal });
        for (const item of page.inferenceProfileSummaries ?? []) {
          if (item.status === "ACTIVE" && !nonChatModel.test(item.inferenceProfileId ?? "") &&
              item.models?.some(({ modelArn }) => modelArn && !nonChatModel.test(modelArn))) {
            models.push({ id: item.inferenceProfileId, name: item.inferenceProfileName, free: false });
          }
        }
        nextToken = page.nextToken;
        if (!nextToken) break;
      }
      return models;
    };
    const [catalog, inferenceProfiles] = await Promise.all([
      foundationModels(client, ListFoundationModelsCommand, signal),
      profiles().catch((error) => {
        if ([401, 403].includes(error?.$metadata?.httpStatusCode)) return [];
        throw error;
      }),
    ]);
    return [...inferenceProfiles, ...(catalog.modelSummaries ?? []).filter((model) =>
      (!model.modelLifecycle || model.modelLifecycle.status === "ACTIVE") && !nonChatModel.test(model.modelId ?? ""))
      .map((model) => ({ id: model.modelId, name: model.modelName, free: false }))];
  } finally {
    client.destroy();
  }
}

async function googleCatalog(connection, signal) {
  const models = [];
  let token;
  for (let i = 0; i < 8; i++) {
    const page = await readJson(await vertexCatalog(connection, signal, 100, token));
    if (!page || typeof page !== "object" || (page.publisherModels && !Array.isArray(page.publisherModels))) {
      throw new ProviderError("The provider returned an invalid model catalog.");
    }
    for (const model of page.publisherModels ?? []) {
      const id = typeof model?.name === "string" && model.name.split("/").at(-1).split("@")[0];
      if (id && /^gemini-\d+(?:\.|-)/.test(id) && !/(image|tts|audio|robot|embedding|live|experimental)/.test(id) &&
          !["DEPRECATED", "RETIRED"].includes(model.versionState)) {
        models.push({ id, name: model.displayName, free: false });
      }
    }
    token = page.nextPageToken;
    if (typeof token !== "string" || !token || token.length > 5000) break;
  }
  return models.sort((a, b) => b.id.localeCompare(a.id, "en", { numeric: true }));
}

export async function discoverModels(connection, signal = AbortSignal.timeout(18_000)) {
  return providerCall(signal, async () => {
    let models;
    if (connection.type === "bedrock") models = await awsCatalog(connection, signal);
    else if (connection.type === "vertex") models = await googleCatalog(connection, signal);
    else {
      const endpoint = openAiEndpoint(connection);
      const isFreeModel = endpoint.baseUrl === freeModelBase;
      const data = await readJson(await openAiCatalog(endpoint, signal));
      if (!Array.isArray(data?.data)) throw new ProviderError("The provider returned an invalid model catalog.");
      models = data.data.filter((model) => model && typeof model.id === "string" &&
          model.model_eligibility?.status !== "ineligible" && !notTextGeneration(model))
        .map((model) => ({ id: model.id, name: model.name ?? model.display_name,
          free: isFreeModel && typeof model.free !== "boolean" ? freeModelPlan.has(model.id) : pricingFlag(model) }));
      if (isFreeModel) {
        const recommended = ["gpt-6-luna", "claude-haiku-5.5"]
          .map((id) => models.find((model) => model.id === id && model.free)).find(Boolean);
        if (recommended) models.unshift(recommended);
      }
      if (connection.type === "foundry" && connection.deployment) {
        models.unshift({ id: connection.deployment, name: connection.deployment, free: null });
      }
    }
    const unique = new Map();
    for (const { id, name, free } of models) {
      if (!modelId.safeParse(id).success || unique.has(id)) continue;
      const display = typeof name === "string" && name.trim() ? name.trim().slice(0, 160) : id;
      unique.set(id, { id, name: display, free });
    }
    return [...unique.values()].sort((a, b) => Number(b.free === true) - Number(a.free === true)).slice(0, 500);
  });
}

const maxTokens = 5_000;

export async function complete(connection, model, messages, signal = AbortSignal.timeout(50_000)) {
  return providerCall(signal, async () => {
    if (!modelId.safeParse(model).success) throw new ProviderError("Choose a valid model ID.", 400);

    const system = messages.filter(({ role }) => role === "system").map(({ content }) => content);
    const conversation = messages.filter(({ role }) => role !== "system");
    let text;
    if (connection.type === "bedrock") {
      const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
      const client = new BedrockRuntimeClient(awsOptions(connection));
      try {
        const data = await client.send(new ConverseCommand({
          modelId: model,
          system: system.map((text) => ({ text })),
          messages: conversation.map(({ role, content }) => ({ role, content: [{ text: content }] })),
          inferenceConfig: { maxTokens },
        }), { abortSignal: signal });
        text = data.output?.message?.content?.map((part) => part.text ?? "").join("");
      } finally {
        client.destroy();
      }
    } else if (connection.type === "vertex") {
      const { location, project } = connection;
      if (!/^gemini-[\w.-]+$/.test(model)) throw new ProviderError("Choose a Google publisher Gemini model for Vertex.", 400);
      const endpoint = `${vertexOrigin(location)}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`;
      const data = await readJson(await request(endpoint, vertexHeaders(connection), signal, {
        systemInstruction: { parts: system.map((text) => ({ text })) },
        contents: conversation.map(({ role, content }) => ({ role: role === "assistant" ? "model" : "user", parts: [{ text: content }] })),
        generationConfig: { maxOutputTokens: maxTokens, responseMimeType: "application/json" },
      }));
      const parts = data?.candidates?.[0]?.content?.parts;
      text = Array.isArray(parts) && parts.filter((part) => part && !part.thought && typeof part.text === "string")
        .map((part) => part.text).join("");
    } else {
      const { baseUrl, headers, maxKey, pinned } = openAiEndpoint(connection);
      const data = await readJson(await request(baseUrl + "/chat/completions", headers, signal, {
        model, messages, [maxKey]: maxTokens,
      }, pinned));
      text = data?.choices?.[0]?.message?.content;
    }
    if (typeof text !== "string" || !text.trim() || text.length > 65_536) {
      throw new ProviderError("The model returned missing or oversized text.");
    }
    return text.trim();
  });
}
