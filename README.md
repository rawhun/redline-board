# Redline Board

Redline Board is an anime-styled venture diligence simulator. Pitch a business idea to six AI investors, read each research pass and investment decision, and download the executive brief as a PDF. The app runs on Next.js and uses the caller’s model credentials.

## Run locally

Use Node.js 22 and npm.

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000), select **Pitch Idea**, and test a provider connection. To verify a production build, run `npm test`, `npm run build`, then `npm start`. If Turbopack’s file watcher fails in a managed local environment, use `npm run dev -- --webpack`.

## Deploy from GitHub to Vercel

1. Push this directory’s contents, including the lockfile, to a new GitHub repository. The included GitHub Actions workflow installs dependencies, runs tests, and builds the app.
2. In Vercel, import that repository. Use the Next.js preset, this directory as the root, Node.js 22.x, and Fluid Compute.
3. Add any optional values from [.env.example](.env.example) in the project’s server environment variables. Deploy. Check `GET /api/v1/health`, then test the BYOK workflow with an authorized chat model before sharing the URL.

The evaluate route reserves 200 seconds on Vercel. Its application deadline is 180 seconds, with a separate 82-second cap on each six-call phase. There are up to 12 model calls per pitch. Choose a model that returns JSON with enough output budget and can handle the panel’s parallel requests. A throttled or invalid reply ends the run with an actionable error and no partial investment report.

## Connect a model

| Connection type | Required credentials and setup |
| --- | --- |
| **Gateway** | An OpenAI-compatible base URL serving `/models` and `/chat/completions`, plus the auth scheme and key. Vercel AI Gateway, OpenRouter, and OpenAI accept their host URLs or full API base URLs. For other providers, enter the full public HTTPS API base URL, including a path such as `/v1` or `/openai/v1` when the provider requires it. Use the credentials issued for that provider. A deployment can set `GATEWAY_ALLOWED_HOSTS` to restrict custom Gateway hostnames. Choose the **None** auth scheme for a Gateway that does not require a key. |
| **Bedrock** | An AWS region, access key ID, secret access key, and session token for temporary credentials. Allow `bedrock:ListFoundationModels`, `bedrock:InvokeModel`, and optionally `bedrock:ListInferenceProfiles`. Some models need a cross-region inference profile ID and the corresponding region permissions. |
| **Vertex** | Google Cloud project ID or number, location (including `global`), and an OAuth access token with the Cloud Platform scope, such as `gcloud auth print-access-token`. Enable Vertex AI, give the identity appropriate Vertex and consumer-project permissions, and refresh the token when it expires. Discovery lists Google publisher Gemini text models. |
| **Foundry** | A Microsoft Foundry resource URL (or its `/openai/v1` URL), resource API key, and the deployed chat model’s name when it differs from its catalog ID. Check that the chosen model is deployed and supports chat completions. |

A deployed app reaches a Gateway from the Vercel server, so a Gateway running on your laptop needs the local app. To use a Gateway under your control on the same machine as the Next.js development server, set `GATEWAY_DEV_ORIGIN=http://127.0.0.1:11434` (adjust the port to your service), restart Next.js, and enter `http://127.0.0.1:11434/v1` when that is the service’s API path. The local origin setting is development-only.

### FreeModel connection checks

Choose **Gateway → FreeModel** to fill in `https://freemodel.in/v1` and select **Authorization · Bearer**. Paste only the `fm_…` key and click **Test Connection**. Enable [inference and models:read](https://freemodel.in/docs/api-keys) on the key. Changing the gateway address clears the key.

- **Health and latency** checks the key with a no-cost token count. If that times out after eight seconds or returns an unusable response, the app checks access to a single model using the same key. “Inference untested” means the model lookup succeeded but the token count could not confirm inference access. A key rejection stops the check.
- **Model discovery** reads the [public catalog](https://freemodel.in/docs/models) separately and retries once with the key if the public list is unavailable. The catalog can include paid models. A model count alone does not validate credentials. **Continue** requires both checks to succeed.
- Each check has a 25-second server deadline inside a 30-second Vercel function. The browser stops waiting after 35 seconds. If both checks time out, retry after checking the provider’s status. A deployment with a custom hostname allowlist must include `freemodel.in`.

The app marks models on the [published free plan](https://freemodel.in/docs/free-plan) and runs calls in groups of three. Simultaneous pitches on the same account share the provider’s concurrency limit.

The connection test makes independent reachability and discovery requests in parallel. Vercel uses its signed-in credit balance endpoint and OpenRouter uses its key status endpoint for the reachability probe. Catalog access can differ from chat inference access. A `free` value of `true` requires explicit free pricing metadata or documented FreeModel plan eligibility, `false` indicates a paid offering, and `null` means pricing is unknown. The suggested model prefers an explicitly free chat listing when available. Free models may have separate provider quotas. Choose overrides in the connection screen if the default is unsuitable for a particular investor.

The browser sends credentials to this app over HTTPS in the request body. The app keeps them in memory for the current browser workflow, sends them only to the selected provider from its backend, and clears them when you change connections or close the page. It does not persist credentials or send them to the search service or PDF.

## Research and estimates

The first model pass evaluates submitted claims, the business domain, market mechanics, feasibility, unit economics, and failure risks. All six research responses must validate before the verdict phase starts. Evidence tags distinguish submission facts, research and inference, estimates, and unverified claims. The server assigns **Fact** only to submission facts it can confirm. Publisher snippets and model-generated conclusions remain **Research/Inference** or **Unverified**.

For optional live web grounding, deploy with `BRAVE_SEARCH_API_KEY` and enter a **Public research topic** when pitching. Only that public topic is sent to Brave. The connected model receives the pitch, optional context, and returned search snippets. A missing topic, unavailable search service, or empty results falls back to a model-based research pass. Apply a rate limit to `POST /api/v1/evaluate` through Vercel Firewall or your reverse proxy and enforce a search budget before enabling this shared paid key on a public deployment. Without a shared key, there is no operator-funded model or search usage.

Investment checks are simulated in USD. Total cost means launch plus operating costs in months 1–12. Smooth-case earnings mean cumulative profit over those same months, which can be negative. The executive brief reports medians for cost and earnings and sums the six simulated investment amounts. The PDF is generated in the browser.

## REST API v1

- `GET /api/v1/health` returns service status without credentials.
- `POST /api/v1/health` accepts `{"connection":{...}}` and returns reachability and latency in milliseconds.
- `POST /api/v1/models` accepts the same body and returns `models` and `suggestedModel`. Each model has `id`, `name`, and `free`.
- `POST /api/v1/evaluate` accepts a connection, selected `model`, and a `pitch` of 20–6,000 characters. Optional fields are `market` (1,200 characters), `capital` (500), `researchTopic` (160), and `overrides`, an object keyed by `mira`, `ren`, `akira`, `sora`, `nao`, or `kei` with model IDs as values. The result contains `agents`, `summary`, and `researchMode` (`model` or `web`). Each agent returns research findings and gaps, a verdict, investment amount, cost and earnings estimates, rationale, assumptions, pros, cons, and flaws.

Requests use JSON and are limited to 32 KiB. API failures return `{"error":"message"}` with an HTTP status. These routes support same-origin browsers and direct server-to-server calls.

To try Gateway from a shell, set `GATEWAY_API_KEY` securely and use [jq](https://jqlang.org/) to encode the JSON. Use the suggested model ID or set a known provider model ID before evaluating.

```sh
curl -fsS http://localhost:3000/api/v1/health

connection="$(jq -nc '{type:"gateway",baseUrl:"https://ai-gateway.vercel.sh/v1",authScheme:"bearer",apiKey:env.GATEWAY_API_KEY}')"

printf '%s' "$connection" | jq -c '{connection:.}' |
  curl -fsS http://localhost:3000/api/v1/health \
    -H 'Content-Type: application/json' --data-binary @-

models="$(printf '%s' "$connection" | jq -c '{connection:.}' |
  curl -fsS http://localhost:3000/api/v1/models \
    -H 'Content-Type: application/json' --data-binary @-)"
printf '%s\n' "$models" | jq '{suggestedModel,models}'
model="$(printf '%s' "$models" | jq -er '.suggestedModel')"

printf '%s' "$connection" |
  jq -c --arg model "$model" '{
    connection:., model:$model,
    pitch:"I am building scheduling software for independent repair shops.",
    market:"Single-location shops in the United States",
    capital:"I can commit $80,000 to a 12-month pilot."
  }' |
  curl -fsS http://localhost:3000/api/v1/evaluate \
    -H 'Content-Type: application/json' --data-binary @-

unset connection model models
```

For the remaining connection shapes, replace the Gateway object with one of these.

```js
{ type: 'bedrock', region, accessKeyId, secretAccessKey, sessionToken }
{ type: 'vertex', project, location, accessToken }
{ type: 'foundry', baseUrl, apiKey, deployment }
```

## License

[MIT](LICENSE). The original character artwork is included in the source. Barlow Condensed and IBM Plex Mono are distributed as font dependencies under the SIL Open Font License.
