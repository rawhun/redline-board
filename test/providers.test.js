import assert from "node:assert/strict";
import dns from "node:dns";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import { test } from "node:test";
import { BedrockClient } from "@aws-sdk/client-bedrock";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { checkHealth, complete, connectionSchema, discoverModels } from "../lib/providers.js";

const messages = [{ role: "system", content: "Return JSON." }, { role: "user", content: "Sample pitch" }];

test("Gateway uses its auth probe and discovers only text models with truthful pricing", async (t) => {
  const gateway = connectionSchema.parse({
    type: "gateway", baseUrl: "https://openrouter.ai/", authScheme: "bearer", apiKey: "fixture-only",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer fixture-only");
    if (url.endsWith("/key")) return Response.json({ data: {} });
    if (url.endsWith("/models")) return Response.json({
      data: [
        { id: "partner/unknown", name: "  " },
        { id: "partner/embedding", pricing: { prompt: "0", completion: "0" } },
        { id: "scaledown/toolcall:free", architecture: { output_modalities: ["text"] },
          supported_parameters: ["tool_choice", "tools"], pricing: { prompt: "0", completion: "0" } },
        { id: "partner/free", name: "Free chat", pricing: { prompt: "0", completion: 0 } },
        { id: "partner/price", pricing: { prompt: "0", completion: "0", request: "0.01" } },
        { id: "~partner/chat-latest" },
      ],
    });
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "partner/free");
    assert.equal(body.max_completion_tokens, 5_000);
    assert.deepEqual(body.messages, messages);
    return Response.json({ choices: [{ message: { content: "  {}  " } }] });
  });
  const [health, models] = await Promise.all([checkHealth(gateway), discoverModels(gateway)]);
  assert.ok(health.latencyMs >= 0);
  assert.deepEqual(models, [
    { id: "partner/free", name: "Free chat", free: true },
    { id: "partner/unknown", name: "partner/unknown", free: null },
    { id: "partner/price", name: "partner/price", free: false },
    { id: "~partner/chat-latest", name: "~partner/chat-latest", free: null },
  ]);
  assert.equal(await complete(gateway, models[0].id, messages), "{}");
});

test("Vercel checks credentials on the credits endpoint and uses team model eligibility", async (t) => {
  const gateway = connectionSchema.parse({
    type: "gateway", baseUrl: "https://ai-gateway.vercel.sh/v1", authScheme: "bearer", apiKey: "fixture-only",
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/credits")) {
      const token = new Headers(options.headers).get("Authorization");
      return token === "Bearer fixture-only" ? Response.json({ balance: "1" }) : new Response(null, { status: 401 });
    }
    assert.equal(url, "https://ai-gateway.vercel.sh/v1/models?include_availability");
    return Response.json({ data: [
      { id: "vendor/chat-off", model_eligibility: { status: "ineligible" } },
      { id: "vendor/picture", modalities: { output: ["image"] } },
      { id: "vendor/audio-only-input", modalities: { input: ["audio"], output: ["text"] } },
      { id: "vendor/chat", modalities: { input: ["text"], output: ["text"] }, model_eligibility: { status: "eligible" } },
    ] });
  });
  assert.ok((await checkHealth(gateway)).latencyMs >= 0);
  await assert.rejects(checkHealth({ ...gateway, apiKey: "wrong-fixture-key" }), { name: "ProviderError", status: 403 });
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(await discoverModels(gateway), [{ id: "vendor/chat", name: "vendor/chat", free: null }]);
});

test("provider boundaries keep unapproved requests local and upstream errors private", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/models");
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer fixture-only");
    return new Response("provider-private-detail", { status: 401 });
  });
  const gateway = { type: "gateway", baseUrl: "https://example.test/v1", authScheme: "none" };
  assert.equal(connectionSchema.safeParse({ ...gateway, authScheme: "bearer" }).success, false);
  await assert.rejects(checkHealth(gateway), { name: "ProviderError", status: 400 });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(checkHealth({ ...gateway, baseUrl: "https://api.openai.com/v1", authScheme: "bearer", apiKey: "fixture-only" }), (error) => {
    assert.equal(error.status, 403);
    assert.doesNotMatch(error.message, /provider-private-detail/);
    return true;
  });
});

const customGateway = {
  type: "gateway", baseUrl: "https://models.example.net/llm/v1", authScheme: "api-key", apiKey: "fixture-only",
};
const publicRecords = [{ address: "1.1.1.1", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }];

function setupGatewayTransport(t, records, responseFor, hostname = "models.example.net") {
  t.mock.method(dns, "lookup", (host, options, callback) => {
    assert.equal(host, hostname);
    assert.equal(options.all, true);
    queueMicrotask(() => callback(null, records));
  });
  return t.mock.method(https, "request", (endpoint, options, onResponse) => {
    assert.equal(endpoint.hostname, hostname);
    assert.equal(options.servername, endpoint.hostname);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.agent, false);
    const request = new EventEmitter();
    request.end = (body) => options.lookup(endpoint.hostname, { all: true }, (error, addresses) => {
      if (error) return request.emit("error", error);
      assert.deepEqual(addresses, records);
      const [status, value] = responseFor(endpoint.pathname, options, body);
      const response = Readable.from([Buffer.from(JSON.stringify(value))]);
      response.statusCode = status;
      onResponse(response);
    });
    return request;
  });
}

function setGatewayHosts(t, value) {
  const original = process.env.GATEWAY_ALLOWED_HOSTS;
  if (value === undefined) delete process.env.GATEWAY_ALLOWED_HOSTS;
  else process.env.GATEWAY_ALLOWED_HOSTS = value;
  t.after(() => {
    if (original === undefined) delete process.env.GATEWAY_ALLOWED_HOSTS;
    else process.env.GATEWAY_ALLOWED_HOSTS = original;
  });
}

test("custom HTTPS Gateway uses validated DNS answers for TLS, catalogs and inference", async (t) => {
  setGatewayHosts(t, undefined);
  const transport = setupGatewayTransport(t, publicRecords, (path, options, body) => {
    assert.equal(options.headers["api-key"], "fixture-only");
    if (path === "/llm/v1/models") return [200, { data: [{ id: "provider/chat" }] }];
    assert.equal(path, "/llm/v1/chat/completions");
    assert.deepEqual(JSON.parse(body).messages, messages);
    return [200, { choices: [{ message: { content: "{}" } }] }];
  });
  assert.ok((await checkHealth(customGateway)).latencyMs >= 0);
  assert.deepEqual(await discoverModels(customGateway), [{ id: "provider/chat", name: "provider/chat", free: null }]);
  assert.equal(await complete(customGateway, "provider/chat", messages), "{}");
  assert.equal(transport.mock.callCount(), 3);
});

test("custom Gateway rejects mixed DNS addresses and private or insecure URLs", async (t) => {
  setGatewayHosts(t, undefined);
  const transport = setupGatewayTransport(t, [...publicRecords, { address: "10.0.0.1", family: 4 }], () => {
    assert.fail("A hostname with non-public DNS answers must never connect.");
  });
  await assert.rejects(checkHealth(customGateway), { status: 400, message: /private or reserved/ });
  await assert.rejects(checkHealth({ ...customGateway, baseUrl: "http://models.example.net/v1" }), { status: 400, message: /HTTPS/ });
  await assert.rejects(checkHealth({ ...customGateway, baseUrl: "https://127.0.0.1/v1" }), { status: 400, message: /public Gateway hostname/ });
  assert.equal(transport.mock.callCount(), 1);
});

test("Gateway never follows redirects and can restrict custom hostnames by operator choice", async (t) => {
  setGatewayHosts(t, "models.example.net");
  const transport = setupGatewayTransport(t, publicRecords, () => [302, {}]);
  await assert.rejects(discoverModels(customGateway), { status: 400, message: /redirected/ });
  await assert.rejects(checkHealth({ ...customGateway, baseUrl: "https://other.example.net/v1" }), { status: 400, message: /limits custom/ });
  assert.equal(transport.mock.callCount(), 1);
});

test("FreeModel labels documented models from the live API catalog and recommends GPT-6 Luna", async (t) => {
  setGatewayHosts(t, undefined);
  const gateway = { ...customGateway, baseUrl: "https://freemodel.in/v1/", authScheme: "bearer" };
  setupGatewayTransport(t, publicRecords, (path, options) => {
    assert.ok(["/v1/models", "/another-api/models"].includes(path));
    assert.equal(options.headers.authorization, path === "/v1/models" ? undefined : "Bearer fixture-only");
    return [200, { data: [
      { id: "claude-sonnet-5" }, { id: "grok-4.7", free: false }, { id: "claude-haiku-5.5" }, { id: "grok-4.6" },
      { id: "gpt-6-luna", pricing: { input_per_1k: 0.0001, output_per_1k: 0.0005 } },
    ] }];
  }, "freemodel.in");
  const models = await discoverModels(gateway);
  assert.deepEqual(models.map(({ id, free }) => [id, free]), [
    ["gpt-6-luna", true], ["claude-haiku-5.5", true], ["claude-sonnet-5", false], ["grok-4.7", false], ["grok-4.6", false],
  ]);
  const generic = await discoverModels({ ...gateway, baseUrl: "https://freemodel.in/another-api" });
  assert.equal(generic.find(({ id }) => id === "gpt-6-luna").free, null);
});

test("FreeModel requires a valid auth header on its free token-count health probe", async (t) => {
  setGatewayHosts(t, undefined);
  const gateway = { ...customGateway, baseUrl: "https://freemodel.in/v1", authScheme: "x-api-key" };
  const transport = setupGatewayTransport(t, publicRecords, (path, options, body) => {
    if (path === "/v1/models/gpt-6-luna") return [200, { id: "wrong-id" }];
    assert.equal(path, "/v1/messages/count_tokens");
    assert.equal(options.method, "POST");
    assert.equal(JSON.parse(body).model, "gpt-6-luna");
    const token = options.headers["x-api-key"];
    if (token === "fixture-only") return [200, { input_tokens: 4 }];
    if (token === "wrong-fixture-key") return [401, { error: "private upstream details" }];
    return [200, { status: "unexpected response" }];
  }, "freemodel.in");
  assert.ok((await checkHealth(gateway)).latencyMs >= 0);
  await assert.rejects(checkHealth({ ...gateway, apiKey: "wrong-fixture-key" }), { status: 403 });
  await assert.rejects(checkHealth({ ...gateway, apiKey: "unexpected-response-key" }), { status: 502 });
  await assert.rejects(checkHealth({ ...gateway, authScheme: "none" }), { status: 400, message: /Bearer or x-api-key/ });
  assert.equal(transport.mock.callCount(), 4);
});

const freeModel = { ...customGateway, baseUrl: "https://freemodel.in", authScheme: "bearer" };

test("FreeModel recovers from a malformed token count only with an authenticated model response", async (t) => {
  setGatewayHosts(t, undefined);
  const transport = setupGatewayTransport(t, publicRecords, (path, options) => {
    assert.equal(options.headers.authorization, "Bearer fixture-only");
    if (path === "/v1/messages/count_tokens") return [200, { input_tokens: null }];
    assert.equal(path, "/v1/models/gpt-6-luna");
    return [200, { id: "gpt-6-luna" }];
  }, "freemodel.in");
  assert.equal((await checkHealth(freeModel)).verification, "model-access");
  assert.equal(transport.mock.callCount(), 2);
});

test("FreeModel falls back after a stalled probe and keeps the outer deadline", async (t) => {
  setGatewayHosts(t, undefined);
  const deadline = new AbortController();
  const probe = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, 8_000);
    return probe.signal;
  });
  const calls = [];
  t.mock.method(https, "request", (url, options, respond) => {
    calls.push(url.pathname);
    const request = new EventEmitter();
    request.end = () => {
      if (url.pathname.endsWith("/count_tokens")) {
        options.signal.addEventListener("abort", () => request.emit("error", options.signal.reason));
        probe.abort(new DOMException("Timed out", "TimeoutError"));
      } else {
        assert.equal(options.signal, deadline.signal);
        const response = Readable.from([Buffer.from('{"id":"gpt-6-luna"}')]);
        response.statusCode = 200;
        respond(response);
      }
    };
    return request;
  });
  const result = await checkHealth(freeModel, deadline.signal);
  assert.equal(result.verification, "model-access");
  assert.deepEqual(calls, ["/v1/messages/count_tokens", "/v1/models/gpt-6-luna"]);
});

test("FreeModel discovery retries an unusable public catalog with credentials", async (t) => {
  setGatewayHosts(t, undefined);
  const transport = setupGatewayTransport(t, publicRecords, (path, options) => {
    assert.equal(path, "/v1/models");
    if (!options.headers.authorization) return [200, { data: [] }];
    assert.equal(options.headers.authorization, "Bearer fixture-only");
    return [200, { data: [{ id: "gpt-6-luna" }] }];
  }, "freemodel.in");
  assert.equal((await discoverModels(freeModel))[0].id, "gpt-6-luna");
  assert.equal(transport.mock.callCount(), 2);
});

test("FreeModel surfaces key scope errors without retrying or revealing upstream messages", async (t) => {
  setGatewayHosts(t, undefined);
  const transport = setupGatewayTransport(t, publicRecords, () => [403, {
    error: { code: "insufficient_scope", message: "hidden detail" },
  }], "freemodel.in");
  await assert.rejects(checkHealth(freeModel), (error) => {
    assert.equal(error.status, 403);
    assert.match(error.message, /inference/);
    assert.doesNotMatch(error.message, /hidden detail/);
    return true;
  });
  assert.equal(transport.mock.callCount(), 1);
});

test("Foundry preserves a custom deployment name and uses the resource's v1 API", async (t) => {
  const foundry = connectionSchema.parse({
    type: "foundry", baseUrl: "https://fixture.services.ai.azure.com", apiKey: "fixture-only", deployment: "my-chat-deployment",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new Headers(options.headers).get("api-key"), "fixture-only");
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "gpt-5-mini" }] });
    assert.equal(url, "https://fixture.services.ai.azure.com/openai/v1/chat/completions");
    assert.equal(JSON.parse(options.body).model, "my-chat-deployment");
    return Response.json({ choices: [{ message: { content: "{}" } }] });
  });
  const models = await discoverModels(foundry);
  assert.equal(models[0].id, "my-chat-deployment");
  assert.equal(await complete(foundry, models[0].id, messages), "{}");
});

test("Vertex uses the Google publisher catalog and preserves the system instruction", async (t) => {
  const vertex = connectionSchema.parse({
    type: "vertex", project: "fixture-project", location: "global", accessToken: "fixture-only",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new Headers(options.headers).get("x-goog-user-project"), "fixture-project");
    if (options.method === "GET") {
      assert.equal(url, "https://us-central1-aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=100");
      return Response.json({
        publisherModels: [{ name: "publishers/google/models/gemini-2.5-flash@001" }, { name: "publishers/google/models/gemini-2.5-flash-image" }],
      });
    }
    assert.equal(url, "https://aiplatform.googleapis.com/v1/projects/fixture-project/locations/global/publishers/google/models/gemini-2.5-flash:generateContent");
    assert.deepEqual(JSON.parse(options.body).systemInstruction.parts, [{ text: "Return JSON." }]);
    return Response.json({ candidates: [{ content: { parts: [{ text: "private reasoning", thought: true }, { text: "{}" }] } }] });
  });
  const models = await discoverModels(vertex);
  assert.deepEqual(models, [{ id: "gemini-2.5-flash", name: "gemini-2.5-flash", free: false }]);
  assert.equal(await complete(vertex, models[0].id, messages), "{}");
});

test("Bedrock discovers active profiles and calls Converse with the selected profile", async (t) => {
  const bedrock = connectionSchema.parse({
    type: "bedrock", region: "us-east-1", accessKeyId: "FIXTUREACCESSKEYID11", secretAccessKey: "fixture-only",
  });
  t.mock.method(BedrockClient.prototype, "send", async (command) => {
    if (command.constructor.name === "ListFoundationModelsCommand") {
      assert.equal(command.input.byOutputModality, "TEXT");
      return { modelSummaries: [{ modelId: "amazon.nova-lite-v1:0", modelName: "Nova Lite" }] };
    }
    return {
      inferenceProfileSummaries: [{
        status: "ACTIVE", inferenceProfileId: "us.amazon.nova-lite-v1:0", inferenceProfileName: "US Nova Lite",
        models: [{ modelArn: "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-lite-v1:0" }],
      }],
    };
  });
  t.mock.method(BedrockRuntimeClient.prototype, "send", async (command) => {
    assert.equal(command.constructor.name, "ConverseCommand");
    assert.equal(command.input.modelId, "us.amazon.nova-lite-v1:0");
    assert.deepEqual(command.input.system, [{ text: "Return JSON." }]);
    return { output: { message: { content: [{ text: "{}" }] } } };
  });
  const models = await discoverModels(bedrock);
  assert.equal(models[0].id, "us.amazon.nova-lite-v1:0");
  assert.equal(await complete(bedrock, models[0].id, messages), "{}");
});
