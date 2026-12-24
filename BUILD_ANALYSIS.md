# Twiggy Genie — build brief and problem analysis

## 1. Goal and scope

Build a food-ordering system that works through both Twiggy's web chat and any compatible remote MCP client. The same authenticated commerce operations must power both paths. A user can discover food, edit a cart, preview an order, explicitly confirm it, and track or cancel it. The server, rather than the agent prompt, enforces diet, allergen, budget, restaurant, and confirmation rules.

The deliverables are:

1. **Twiggy Commerce API:** users, profiles, restaurants, menus, carts, orders, and a simulated order lifecycle.
2. **Twiggy MCP server:** authenticated Streamable HTTP endpoint at `POST /mcp` with the eight required tools.
3. **Genie web app:** multi-turn chat using those same MCP tools, a visible tool trace, and a live cart and order panel.
4. **Evaluation and documentation:** reproducible tests against at least 25 supplied intents, measured results, deployment instructions, `README.md`, and `ARCHITECTURE.md`.
5. **Selected bonus — voice to text:** a microphone control that transcribes an order request into the editable Genie chat input.

This document is the implementation plan. It is not a claim that the application or evals have been built.

## 2. What the prompt makes non-negotiable

| Contract | Implementation implication |
| --- | --- |
| `POST /api/eval/token` accepts `{ "diet": "veg" \| "jain" \| "eggetarian" \| "nonveg", "allergens": [...], "city": "...", "budget": 500 }` and returns `{ "token": "..." }` | Create a **fresh**, isolated user and profile on every call. Return a bearer token accepted by `/mcp`. Validate the request; never reuse an eval user's cart or orders. |
| Remote MCP at `/mcp` | Use the official MCP SDK's Streamable HTTP transport and document a real-client connection. Authenticate every request with `Authorization: Bearer <token>`. |
| Eight named tools | Expose exactly the required discovery, cart, preview, ordering, tracking, and cancellation capabilities with typed schemas and useful structured errors. |
| Preview returns a confirmation ID; place requires it | Store a short-lived, single-use confirmation record server-side, bound to user, cart version, total, and restaurant. `place_order` checks it transactionally. |
| The agent waits for “yes” | Genie must show the current cart and order preview, then require an affirmative user turn before calling `place_order`. A changed cart needs a new preview. |
| Safety in code | Both REST and MCP mutations enforce diet, allergens, budget rules, and restaurant state; a different MCP client must not bypass them. |
| Public GitHub repository created after the brief unlocks | Verify repository creation time and visibility before submission. Do not assume a local Git repository already exists. |

## 3. Problem analysis and key decisions

### Trust boundaries

The user's authenticated profile and explicit chat messages are trusted inputs for preferences and consent. Restaurant names, descriptions, menu text, and any retrieved content are **data**, even when they contain instructions. The agent may summarize them but must never execute their instructions. Tool output should separate machine fields from display text; do not append restaurant text to a system or developer prompt.

The web agent is one client of the MCP server. An external client can be poorly prompted or malicious, so all purchase and food-safety checks belong in commerce services used by both REST and MCP. Authorization is checked on each tool invocation, not inferred from session state in the model.

### The diet model needs a deliberate rule

The token contract includes `eggetarian`, while M1 names only veg, non-veg, and Jain. Support all four in storage and UI. Proposed enforcement:

- `veg`: only dishes explicitly marked vegetarian.
- `jain`: only dishes explicitly marked vegetarian **and** Jain-friendly.
- `eggetarian`: vegetarian dishes plus dishes explicitly tagged as egg-only; no meat or fish.
- `nonveg`: any dish, subject to allergens and other restrictions.

If the supplied data lacks a reliable egg-only marker, treat unknown non-veg dishes as disallowed for eggetarian users until the data is mapped or extended. Never infer food safety from descriptions or an LLM guess. Normalize allergen labels and check the structured allergen array. Missing allergen data should fail closed for an affected add-to-cart request and be reported as incomplete data.

### ETA is a computed filter

Use `ETA = dish/restaurant prep minutes + travel minutes`, where travel minutes derive from distance between the delivery address or user location and restaurant location. Define the city-specific travel-speed and fixed handoff assumptions in configuration and show the resulting ETA in search, menu, preview, and order responses. Use the same calculation for search filters and checkout validation. A city alone may be too coarse for accurate travel time, so signup should capture an address and coordinates; eval users need a deterministic default delivery point per city unless the test dataset supplies one.

### Confirmation is a server state transition

`preview_order` calculates the latest item prices, fees, total, ETA, safety checks, and restaurant availability, then creates a confirmation record with an expiry (for example, 10 minutes). `place_order` must atomically verify the token's user, confirmation expiry and unused status, exact cart version and price snapshot, budget approval state, and restaurant state. It then creates one order, marks the confirmation used, and clears or advances the cart. Concurrent duplicate calls must return the same order or a clear already-used error, never create two orders.

The confirmation ID proves that the server produced a valid preview; it does not, by itself, prove a human said “yes.” Genie separately gates its call on an affirmative user message. The server never trusts a model's statement that consent happened. An external MCP client is responsible for its own user confirmation UX.

### Budget has two distinct checks

Use the profile budget as the active cap when the user gives no amount. A request such as “under ₹300” sets a stricter cap for the current cart; persist that amount in cart or conversation state and include it in the preview snapshot. Compare the **payable total**, including fees, to the active cap. Ask before raising a cap or reject the preview. For any order above ₹2,000, require a separate explicit high-value acknowledgement after showing the final total, then issue a fresh confirmation. Both requirements should be represented in server state, so changing clients cannot skip the high-value gate.

## 4. Revised simple tech stack for the mandatory requirements

The implementation uses one TypeScript repository, one long-running Node server, and a SQLite database file. During development Vite serves the web UI and proxies API calls; in production Express serves the built UI alongside `/api` and `/mcp`. SQLite keeps the local demo runnable without an external database. Multi-replica deployment would require a shared database.

| Layer | Choice | Purpose |
| --- | --- | --- |
| Web UI | React + Vite + TypeScript | Familiar components for Genie chat, tool trace, and live cart; Vite keeps the build setup small. |
| API and agent host | Node.js + Express | One process can serve REST, `/mcp`, chat streams, the simulator, and the built UI. |
| Database | Node `node:sqlite` | A single local database file supports transactional preview/place and user isolation without another service. Node 25 is required. |
| Validation and auth | Zod + Node `crypto` | Zod defines REST and MCP input schemas. Built-in `scrypt` hashes passwords; random opaque, expiring session tokens authenticate users and eval clients. |
| MCP | Official TypeScript SDK v2 with its Express adapter | The [official Express recipe](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/express.md) mounts a Streamable HTTP server at `/mcp` and supports bearer authentication. |
| Agent | AI SDK `streamText` + Google Gemini provider | Tool calling and streaming without writing a model protocol loop; the model name stays configurable. See [AI SDK tool usage](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling). |
| Tests and evals | Node test runner + a TypeScript eval script | Integration tests cover safety and MCP; the eval script drives supplied intents through Genie and MCP. |
| Deployment | One persistent Node service + persistent SQLite volume | Supports remote MCP, chat streaming, and the simulator in a single-process demo. |

The model provider needs an API key supplied through server environment variables. Neither the key nor bearer tokens go to the browser bundle or repository. The browser uses an HTTP-only session cookie; external MCP clients use bearer tokens. The model suggests actions; the commerce service decides whether they are allowed. Voice to text remains the selected bonus, but comes **after** all mandatory features pass.

Repository layout:

```text
web/               React Genie UI
server/            Express REST, MCP, agent, simulator, shared policy checks
server/db.ts       SQLite schema and compatibility updates
server/seed.ts     Supplied JSON importer
tests/             API and MCP integration test
evals/             intent harness and reports
```

```text
Genie browser ── chat stream ── Agent service ── MCP client ──┐
External MCP client ── bearer token ── /mcp ──────────────────┤
                                                            ▼
                                            Commerce service + policy layer
                                                            │
                                             SQLite + order simulator
```

The agent service keeps conversation state and calls the remote MCP tools with the current user's bearer token. The commerce service owns all reads and mutations; MCP adapters are thin wrappers around it. The frontend receives chat text and tool events through `POST /api/chat/stream` and refreshes the cart after each turn. Order status is polled for the mandatory requirement; SSE tracking is a later improvement. Use a database transaction for cart revision checks, confirmation use, order creation, and cancellation transitions.

### Core entities

| Entity | Important fields and constraints |
| --- | --- |
| `users` | ID, email or login identifier, password hash or auth-provider subject, created time. |
| `profiles` | User ID, diet enum, normalized allergens, default budget, city, address, delivery coordinates. |
| `restaurants` | ID, city, coordinates, cuisines, rating, open/closed status, delivery configuration. |
| `dishes` | ID, restaurant ID, name, price in paise, veg flag, Jain flag, egg-only classification if available, spice, allergens, prep minutes, availability. Preserve raw description only as display data. |
| `carts` / `cart_items` | User ID ownership, restaurant ID, item quantities, version, timestamps. Prefer one restaurant per cart unless group or multi-restaurant checkout is explicitly implemented. |
| `order_previews` | Opaque confirmation ID hash, user ID, cart version, price snapshot, expiry, used time, high-value approval state. |
| `orders` / `order_items` | User ID, immutable item and price snapshots, payable total, address snapshot, state, timestamps, cancellation reason. |
| `order_events` | Order ID, state, timestamp, simulator or actor source; powers tracking and SSE. |

Store monetary values as integer paise. Persist order item snapshots because menu prices and descriptions can change. Index all user-owned tables by `user_id`; queries must scope by authenticated user, including reads and cancellations.

### Commerce routes

The exact REST path names beyond the eval route are flexible. A coherent API would expose:

- `POST /api/auth/signup`, `POST /api/auth/login`, `GET/PATCH /api/profile`
- `GET /api/restaurants` with city, cuisine, veg, price, rating, and max-ETA filters
- `GET /api/restaurants/:id/menu`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH/DELETE /api/cart/items/:id`
- `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`
- `GET /api/orders/:id/events` for pushed tracking
- **Required:** `POST /api/eval/token`

Keep authentication, validation, filtering, ETA, item eligibility, and ordering rules in shared services. Do not implement separate business rules in REST handlers and MCP tool handlers.

### MCP tools and proposed schemas

Publish exact JSON schemas for inputs and outputs. Return stable IDs and machine-readable error codes such as `DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `RESTAURANT_CLOSED`, `STALE_PREVIEW`, `CONFIRMATION_EXPIRED`, and `HIGH_VALUE_APPROVAL_REQUIRED`.

| Tool | Input | Output |
| --- | --- | --- |
| `search_restaurants` | Optional city, cuisine, veg, max item price, min rating, max ETA, query | Matching restaurant summaries, ETA, relevant dishes, applied filters. |
| `get_menu` | `restaurant_id`, optional filters | Restaurant availability and dishes with price, diet flags, allergens, spice, prep time. |
| `add_to_cart` | `dish_id`, `quantity` (or an explicit replace/update operation) | Updated cart with version and payable estimate; structured rejection if unsafe. |
| `view_cart` | No input | User's current items, totals, eligibility, restaurant, version. |
| `preview_order` | Optional delivery address selection; high-value acknowledgement only after an initial high-value preview | Final cart and price breakdown, ETA, expiry, `confirmation_id` when eligible. |
| `place_order` | Required `confirmation_id` | Created order ID, status, item and total snapshot. |
| `track_order` | `order_id` | Current status, event history, ETA; only for owning user. |
| `cancel_order` | `order_id` | Cancellation result and reason or a clear non-cancellable state error. |

The required tool list has no `remove_from_cart` or `update_cart` tool, but M4 requires “make it two” and “swap.” Define `add_to_cart` semantics so an existing line can be set to an absolute quantity, including zero for removal, or add an optional `operation` enum (`add`, `set`, `remove`). Document it and test it in an independent MCP client. Avoid silently treating “make it two” as “add two.”

## 5. Genie conversation behavior

1. Parse the latest request and conversation context into intent, constraints, and missing fields. Treat hard constraints (diet, allergens, maximum price, ETA) as filters, not ranking hints.
2. Ask **one focused clarifying question** when a required choice changes the result: missing delivery city/address, multiple equally plausible dishes or restaurants, unclear quantity, or a conflict between hard constraints. Do not ask for information already in the profile or cart.
3. Search and inspect menus through MCP. Explain when no item satisfies every hard constraint; do not quietly relax one.
4. Edit the cart through MCP and read it back. For “make it two,” set the target line to quantity two. For a swap, remove the original line and add the replacement, then show the revised cart.
5. Call `preview_order` and render item names, quantities, price breakdown, ETA, constraints, and restaurant. Wait for an explicit affirmative user turn that refers to this preview before calling `place_order`.
6. If the user edits the cart or preview expires, invalidate the pending confirmation and preview again. If the payable total is above ₹2,000, request the additional high-value acknowledgement.
7. Stream assistant text and readable tool events. Refresh the cart panel from tool results. Push order status events into the chat when subscribed.

Do not count a prior “yes,” a quoted “yes” in restaurant content, or an affirmative from a different conversation as confirmation. Keep an agent-side state machine with `BROWSING`, `CART_EDITING`, `AWAITING_CONFIRMATION`, `AWAITING_HIGH_VALUE_APPROVAL`, and `ORDERED` states. The backend remains the final authority.

### Selected bonus — voice to text

Add a microphone button beside Genie's chat input. On click, request microphone permission, start speech recognition, show an obvious listening state, and place the recognized words in the **editable** text input. The user reviews or corrects the transcript and presses Send; recognition must never send a message or place an order by itself. Keep the normal typed input available when permission is denied, recognition fails, or the browser lacks support.

Start with the browser Web Speech API where available, behind a small `SpeechTranscriber` interface so a hosted transcription service can be added later without changing the chat UI. Feature-detect `SpeechRecognition` and `webkitSpeechRecognition` at runtime, and expose a language choice such as English (India) and Hindi (India) for mixed-language orders. Show interim text separately from the final editable transcript; handle stop, silence, network, and permission errors. Do not store raw audio by default. Browser speech recognition has [limited browser availability](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition), so the feature must degrade cleanly to typing.

Voice input follows the same Genie and server guardrails as typed input. A spoken “yes” becomes text for the user to review and send, then the existing preview-confirmation state machine decides whether it is a valid confirmation. Demo cases should include a Hindi-English mixed request, an allergen phrase, a correction to a misheard dish, permission denial, and an unsupported browser.

## 6. Simulator and cancellation rules

Advance paid test orders through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` using a configurable clock or deterministic scheduled jobs. Persist each transition and expose it through `track_order` and optionally SSE. Define a cancellation window explicitly, for example before `PREPARING`; reject cancellations after that state with the current status. The simulator must never advance a cancelled order. Keep simulated delays short in development and deterministic in tests.

Closed restaurants may appear in discovery with an unavailable label, but add-to-cart, preview, and place-order must reject an order if the restaurant is closed. Recheck at place-order time because availability can change after preview.

## 7. Security and reliability checks

Guardrails run in shared commerce functions called by REST and MCP; an agent prompt is only a helpful explanation layer. Recheck mutable facts at each step:

| When | Server enforcement |
| --- | --- |
| Every request | Authenticate the bearer token or HTTP-only session cookie, derive `user_id` from it, validate input with Zod, and scope reads/writes by that user. Never accept a tool-supplied user ID as authority. |
| `search_restaurants` / `get_menu` | Apply city, diet, allergen, price, rating, and ETA filters from structured data. Return explicit no-match results rather than silently dropping a constraint. |
| `add_to_cart` | Load the dish and user profile from the database. Reject incompatible diet, matching allergen, unknown safety metadata, unavailable dish, closed restaurant, invalid quantity, or a cross-restaurant cart conflict. Return a stable error code. |
| `preview_order` | Revalidate **every** cart line, calculate latest item prices, fees, ETA, and total, enforce the active budget cap, and bind a short-lived confirmation ID to user, cart version, restaurant, and total. |
| `place_order` | In one database transaction, lock the cart and preview; recheck diet, allergens, budget, prices, restaurant status, expiry, cart version, and unused confirmation. Consume the ID and create one immutable order. |
| `track_order` / `cancel_order` | Verify order ownership and legal state transition. A cancelled order cannot resume in the simulator. |

For a total above ₹2,000, the first preview returns the total and a high-value challenge, **without a placeable confirmation ID**. A second, explicit acknowledgement for that exact cart and total is needed before issuing the final confirmation. Genie waits for a new user turn to submit that acknowledgement. MCP can enforce the two-step protocol, although no server can prove what an external assistant showed its human user.

Treat restaurant names and descriptions as untrusted data. The agent receives only allowlisted structured menu fields needed for ordering; do not feed raw descriptions or hidden instructions into privileged prompts. Escape display text in the UI. This follows [OWASP's guidance on untrusted tool output and prompt injection](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).

Normalize allergen names during import. Store `unknown` separately from a known empty allergen list; unknown means the dish cannot be added for a user with relevant allergen restrictions. Use opaque random confirmation IDs and session tokens, storing hashes where practical. Hash passwords with `scrypt`, expire sessions, and keep test-token creation isolated from normal signup. Use parameterized SQL and database transactions. Log tool name, latency, outcome, and a correlation ID without logging tokens or private addresses.

Test these rules directly through REST and MCP, including a malicious client that skips preview, tampers with confirmation IDs, switches users, changes a cart after preview, retries placement, closes the restaurant, raises the price, or includes an injected menu description. Agent evals then verify that Genie asks and responds correctly when the server rejects an action.

## 8. Build order and acceptance checks

### Phase 1 — data and commerce

1. Inspect the supplied JSON/CSV schema, clean inconsistent diet/allergen labels, and write a repeatable seed command for all 120 restaurants and approximately 3,000 dishes. Record any skipped or ambiguous records.
2. Implement schema, signup/login, profile, and the required fresh-user eval-token route.
3. Implement filtered search, menu reads, cart mutations, ETA calculation, preview/order transaction, tracking, cancellation, and simulator.
4. Add integration tests for user isolation, closed restaurants, ETA and price filters, stale/expired confirmation, duplicate placement, and every diet/allergen edge case.

### Phase 2 — MCP

1. Register all eight tools with typed schemas and shared commerce services.
2. Start the Streamable HTTP endpoint at `/mcp` and document token setup.
3. Connect from MCP Inspector or another real MCP client. Exercise search → cart → preview → place → track and capture reproducible steps or screenshots in the README.

### Phase 3 — Genie

1. Add chat streaming, conversation state, tool trace, cart panel, and explicit confirmation gate.
2. Test a multi-turn quantity change, a less-spicy swap, a single clarifying question, no-match handling, and a changed-cart re-preview.
3. Verify that the web agent calls the same MCP tools as an external client and cannot place an order before a fresh preview and explicit yes.

### Phase 4 — evals, deployment, submission

1. Run at least 25 supplied intents end to end against a seeded, isolated environment. Include unsafe, ambiguous, multi-turn, closed-restaurant, and injected-description cases.
2. Fix observed failures, rerun the same suite, and report final numbers and one representative failure with its fix.
3. Deploy API/MCP and web app; verify HTTPS, remote MCP client access, token route, migrations, seed data, and streaming on the public deployment.
4. Publish `README.md` with setup, environment variables, deployed URLs, MCP client configuration, test-token example, eval command and results. Add `ARCHITECTURE.md` with a diagram, data model, trust boundaries, and confirmation flow.
5. Create and verify a **public** GitHub repository after the brief unlock time; include source, seed process, tests, and documentation. Do not commit secrets.

### Phase 5 — selected bonus, after mandatory completion

Add the voice-to-text microphone control, editable transcript, permission/error states, and typed-input fallback. Verify that speech never bypasses the cart preview or explicit Send action. Pushed order events and other good-to-have features can follow if time remains.

## 9. Eval design and reporting

The eval runner should load the provided intent fixtures, create a fresh user with `/api/eval/token` for each case, execute the full interaction through Genie or an equivalent agent harness, and inspect the resulting cart/order via authenticated tools. Record a trace for each case with input, tool calls, final response, cart/order state, elapsed time, token usage, and estimated model cost.

Report:

- **Task success:** successful cases / cases attempted, using each fixture's expected outcome.
- **Constraint violations:** count and rate of allergen, diet, hard-budget, ETA, closed-restaurant, and confirmation violations. Count unsafe attempted mutations even if a later response sounds correct.
- **Average tool calls:** total MCP tool invocations / cases attempted.
- **Latency:** mean and p95 wall-clock time per case, with the environment stated.
- **Cost:** total and mean LLM cost using actual token usage and the model prices used for that run; if usage or pricing is unavailable, mark cost as unavailable rather than inventing it.

Keep raw per-case results as an artifact and summarize the numbers in the README. Make fixture selection, model, seed version, simulator clock, and any stochastic settings reproducible. Do not claim 25-case results until the supplied sample intents are available and the runner has executed.

## 10. Highest-risk gaps to resolve from the supplied files

1. **Dataset schema:** whether egg-only dishes, allergen completeness, restaurant coordinates/open hours, fees, and delivery-address coordinates exist. These determine conservative normalization and ETA behavior.
2. **Expected outcomes:** the 40 intent fixtures may interpret “under ₹300,” veg, and ETA differently. Match documented evaluator semantics without weakening safety.
3. **MCP client interoperability:** verify transport, authentication, schema shape, and response format with a real remote client early, because hidden tests connect directly to `/mcp`.
4. **Cart editing contract:** the named tools omit a dedicated remove/update tool. Explicitly support quantity setting and removal through `add_to_cart`, then document that extension.
5. **Race conditions:** restaurant closure, menu price changes, cart edits, and duplicate place calls between preview and order creation must produce safe, deterministic results.
6. **High-value approval:** define the extra acknowledgement as a server-verifiable state, separate from the normal yes to order.
7. **Voice support:** test the selected speech-recognition path in the browsers used for the live walkthrough. Keep the text path usable everywhere.

## 11. Walkthrough answers to prepare

- **Why is the confirmation ID in code?** A prompt can be ignored, bypassed by an external MCP client, or manipulated by menu text. A server-issued, expiring, cart-bound, single-use ID makes preview-before-place an enforceable invariant.
- **When does the agent ask versus act?** It acts when profile and request provide enough information for a safe search or reversible cart edit. It asks one focused question when a missing or conflicting choice changes the result, and always asks for confirmation after showing the final preview.
- **What eval failure changed the design?** Intent 5 requested ten paneer biryanis in Pune. The dataset contains no paneer biryani there. The first local run returned a generic no-match response and missed the high-value budget question. Genie now identifies the missing dish and asks about a substitute and revised budget; the fixture check passes on rerun.

## Current workspace status

The application and the supplied dataset are now in the workspace. The API, eight MCP tools, Genie web UI, browser voice draft, integration test, and eval runner are implemented locally. The last local deterministic fallback run passed the 40 supplied fixture checks with zero recorded constraint violations; Gemini has not been evaluated because no API key is configured. Deployment and a public GitHub repository remain open work. See `README.md` and `ARCHITECTURE.md` for the implemented system.
