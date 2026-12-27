# Twiggy Genie

Twiggy is a food-ordering demo with a commerce API, a remote MCP server, and a Genie chat app. The application loads the supplied `twiggy_genie_v1` dataset: **120 restaurants, 3,000 dishes, and 40 intent fixtures**. Restaurant and dish IDs are preserved.

## Run locally

Requires Node.js 25 or later. SQLite uses Node's built-in `node:sqlite` module and stores the local database at `data/twiggy.sqlite` by default.

```bash
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3000`. The server imports `twiggy_genie_v1/restaurants.json` and `dishes.json` on first start. `npm run seed` imports them explicitly. During development, run `npm run dev:api` and `npm run dev:web` in separate terminals; the web app is then at `http://127.0.0.1:5173`.

Copy `.env.example` to `.env` and set `GEMINI_API_KEY` to your Gemini API key. `npm start` and `npm run dev:api` load `.env` automatically, and the server passes this key directly to the Google AI SDK. Keep the key on the server; do not put it in the React app or commit `.env`. Set `PUBLIC_HOST` to the public hostname when serving `/mcp` remotely. Keep `DATABASE_PATH` on a persistent volume.

## Connect an MCP client

The Streamable HTTP endpoint is `http://127.0.0.1:3000/mcp` locally and `https://YOUR_HOST/mcp` when deployed. Every MCP request needs `Authorization: Bearer TOKEN`.

Create a fresh test user and token:

```bash
curl -X POST http://127.0.0.1:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is `{ "token": "..." }`. Paste that token into MCP Inspector or another Streamable HTTP client as a bearer token. Test `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, and `place_order` in that order. `place_order` requires the `confirmation_id` returned by `preview_order`; a random or expired ID is rejected. The server also exposes `track_order` and `cancel_order`. The [official MCP Express guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/express.md) describes the transport used here.

`add_to_cart` uses an **absolute** `quantity`: setting an existing line to `2` makes it two, and `0` removes it. Search and add tools also accept optional `exclude_allergens` and `requested_diet` so a request's stricter constraints can be carried into the cart and checked again at checkout.

## Genie

Sign up in the web app with city, address, diet, allergens, and budget. Genie calls the same MCP endpoint as an external client. The chat heading shows whether Gemini or local demo rules are active. Chat events stream to the web UI; the right panel shows the current cart and order status. With a Gemini key, the microphone records up to 30 seconds and sends the audio to the authenticated `/api/voice/transcribe` endpoint. Browsers that record MP4 audio convert it to WAV before upload. Without a Gemini key, the button uses browser speech recognition if available. Click the microphone once to start, allow microphone access, speak, then click it again to stop. The transcription fills an editable draft; it never sends a message or places an order automatically. For voice errors, check the message above the composer and make sure microphone permission is allowed for `localhost` or `127.0.0.1`. Set `GEMINI_VOICE_MODEL` if the chat model does not support audio.

With `GEMINI_API_KEY`, Genie uses Gemini through the AI SDK to choose and call Twiggy MCP tools. The default model is `gemini-3.5-flash-lite`; set `GEMINI_MODEL` to another model available to your API key if needed. Without a key, Genie uses a **limited deterministic fallback** for local demos and the supplied fixtures. That fallback handles common requests, quantities, swaps, budget and ETA phrases, and confirmations; it is not a general natural-language model. A live 25-intent Gemini eval has been run; see the results and limitations below.

The Gemini path makes discovery requests read only. For ordering, it must search or inspect a menu before adding a dish. Code checks that the proposed dish matches a named food or category, delivery time, spice request, and budget. The commerce layer independently enforces diet, allergens, availability, cart ownership, and confirmation. Genie checks the actual cart after model tool calls, rolls back rejected partial edits when possible, and shows the server's canonical preview. A cross-restaurant replacement proposal is tied to an exact dish and cart version before a later “yes” executes it. Tool traces include rejected model actions. Natural-language limits still exist; run the Gemini eval with your key before reporting model performance.

The agent cannot invoke `place_order` while browsing. It shows a fresh preview, saves the confirmation ID for that cart version, then waits for a new affirmative user turn. Above ₹2,000, the preview first returns a high-value challenge and requires an additional acknowledgement before issuing a placeable confirmation ID.

## Commerce behavior

- Search filters by city, cuisine, vegetarian preference, item price, restaurant rating, spice, and `prep_minutes + distance-based travel minutes`.
- The default city center is used when a profile lacks delivery coordinates. Travel time is `8 + ceil(distance_km × 3)` minutes. Prices are stored in paise; the current fee policy adds ₹20 delivery and ₹5 service to a nonempty order.
- The profile budget is the default total cap. A smaller amount stated in chat becomes the current cart cap. An order over either cap needs a changed budget before it can proceed.
- Restaurant `is_open` is checked during add, preview, and place. Diet, allergens, item availability, and price are also rechecked at those stages.
- Order status advances through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on a short test clock. Cancellation is allowed only while `PLACED` or `ACCEPTED`.
- Restaurant descriptions are stored but excluded from MCP menu results and agent prompts, because some contain prompt injections.

## Tests and evals

```bash
npm test
npm run eval             # first 25 supplied intents
npm run eval -- --count=40
npm run eval:gemini -- --count=25  # live model eval; uses .env and incurs API usage
```

The integration tests start local servers, connect through a real MCP client, verify the eight tools and safety rules, and simulate model tool decisions without an API key. They verify that a wrong dish is rejected, a server preview overrides a false model claim, discovery cannot mutate the cart, and a second-turn confirmation places an order.

The eval runner creates a fresh user per intent and calls `/api/chat`, which drives MCP tools. It reports fixture-level success, constraint violations, average tool calls, mean and p95 latency, and model cost when known. `npm run eval` always tests the local fallback; `npm run eval:gemini` makes live model calls. The [live Gemini run](evals/results/gemini-25.json) recorded **25/25 fixture checks passing**, 0 recorded constraint violations, 6.56 average tool calls, 6,237 ms mean latency, 10,881 ms p95 latency, and **unknown model cost**. Nine cases used deterministic MCP-backed recovery after a model stream failure. The [deterministic fallback run](evals/results/fallback-40.json) recorded 40/40 fixture checks passing, 0 recorded violations, 3.625 average tool calls, 20.95 ms mean latency, 62 ms p95 latency, and $0 model cost. The eval now checks cart previews for fulfillable order intents and named dish quantities. It still does not measure full multi-turn order placement or model cost; see [REQUIREMENTS_AUDIT.md](REQUIREMENTS_AUDIT.md).

The fallback also distinguishes discovery from ordering. Requests such as “what is availability” and “something sweet” list matching options without changing the cart. “Chat near me” is interpreted as chaat in food context. If the current city has no available desserts, Genie says so instead of repeating the dish already in the cart.

## Project layout

```text
server/              API, auth, commerce rules, MCP, Genie, importer
web/                 React chat, cart, tracking, voice draft
tests/               MCP and API integration test
evals/               intent runner and results
twiggy_genie_v1/      supplied data and expected outcomes
BUILD_ANALYSIS.md    original and revised build analysis
ARCHITECTURE.md      data flow and trust boundaries
```

## Deployment status

The application is deployed at [Twiggy Genie on Railway](https://y-production-e7071a0e.up.railway.app). The `/api/health` endpoint returned `{"ok":true}` after deployment. The public GitHub repository has not yet been published. Follow [DEPLOY.md](DEPLOY.md) for Railway deployment details. A persistent volume is mounted at `/app/data` for SQLite; provide a Gemini API key with usable free-tier access through Railway variables. The app accepts Railway's public hostname automatically. For multiple API replicas, migrate the database to a shared service before scaling. The current setup is a single-process demonstration.
