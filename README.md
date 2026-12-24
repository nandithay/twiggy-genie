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

Copy `.env.example` to `.env` and set environment variables in your shell or process manager. Node does not automatically read `.env`; use your host's environment configuration or `node --env-file=.env --import tsx server/index.ts`. Set `PUBLIC_HOST` to the public hostname when serving `/mcp` remotely. Keep `DATABASE_PATH` on a persistent volume.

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

Sign up in the web app with city, address, diet, allergens, and budget. Genie calls the same MCP endpoint as an external client. Chat events stream to the web UI; the right panel shows the current cart and order status. The microphone control fills an editable text draft where browser speech recognition is available. It never sends a message or places an order automatically.

Set `GEMINI_API_KEY` and optionally `GEMINI_MODEL` to use Gemini through the AI SDK. Without a key, Genie uses a **limited deterministic fallback** for local demos and the supplied fixtures. That fallback handles common requests, quantities, swaps, budget and ETA phrases, and confirmations; it is not a general natural-language model. No Gemini calls have been evaluated in this repository yet.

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
```

The integration test starts a local server, creates eval users, connects through a real MCP client, verifies all eight tools, rejects an allergen dish and an unpreviewed order, checks user isolation, places an order through Genie's second-turn confirmation, and tests the high-value challenge.

The eval runner creates a fresh user per intent and calls `/api/chat`, which drives MCP tools. It reports fixture-level success, constraint violations, average tool calls, mean and p95 latency, and model cost when known. Raw per-case traces are in [evals/results/latest.json](evals/results/latest.json). The last local **deterministic fallback** run against all 40 intents produced 40/40 fixture checks passing, 0 recorded constraint violations, 3.7 average tool calls, 19.375 ms mean latency, 33 ms p95 latency, and $0 model cost. These numbers measure the local fallback on the supplied expected fields; they do not represent Gemini quality or deployed latency. One earlier failure involved a request for ten paneer biryanis in Pune, where the dataset has no paneer biryani. Genie now asks about a substitute and the likely high-value spend instead of silently returning an unrelated item.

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

The application is built and tested locally. It has **not** been deployed or published to a public GitHub repository. A deployment needs Node 25+, a persistent SQLite volume, HTTPS, a configured public host, and a Gemini key for model-backed Genie. For multiple API replicas, migrate the database to a shared service before scaling. The current setup is a single-process demonstration.
