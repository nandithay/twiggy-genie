# Twiggy architecture

```text
React web app ── /api/auth, /api/chat/stream, /api/cart ──┐
                                                        Express server
External MCP client ── bearer token ── /mcp ─────────────┤
                                                        │
Genie agent ── MCP client ── /mcp ────────────────────────┤
                                                        ▼
                                               Commerce policy functions
                                                        │
                                               SQLite + order simulator
```

One Express process serves the REST API, MCP Streamable HTTP endpoint, streamed chat events, static web build, and simulator. Genie uses the official MCP client against `/mcp` with the signed-in user's token. Both Genie and external clients therefore reach the same commerce functions. SQLite is stored on a persistent local volume. The supplied JSON seed retains exact restaurant and dish IDs.

## Ownership and authentication

Signup stores a `scrypt` password hash. Login and `POST /api/eval/token` create random, expiring session tokens; only SHA-256 token hashes are stored. The web app uses an HTTP-only cookie, while MCP uses a bearer token. Each operation derives `user_id` from the session and scopes carts, previews, and orders by that ID. The eval route creates a fresh user on every request.

## Food safety and trust boundary

Structured dish fields determine diet and allergen eligibility. Vegetarian users get `veg_type=veg`, Jain users additionally require `jain_friendly=true`, and eggetarian users can receive vegetarian or explicitly egg-only dishes. Allergen names are normalized on import and profile write. Missing allergen data fails closed for restricted users. Extra restrictions stated in chat are persisted with the cart and rechecked during preview and place.

Restaurant descriptions can contain attacker instructions. They are stored as data, omitted from MCP tool results used by Genie, and never inserted into privileged prompts. The model's proposed tool inputs are validated in code. The commerce layer repeats checks on cart add, preview, and place, so an external MCP client cannot bypass a prompt rule.

When configured, Gemini receives the signed-in profile, current cart, recent conversation, and MCP-backed tools. Discovery turns expose only read tools. For ordering turns, the agent records dishes returned by search or menu and rejects an add for an unseen, unrelated, unavailable, over-budget, too-slow, or insufficiently spicy dish. It carries explicit allergen, diet, ETA, and budget constraints across turns. The final cart preview text is rendered from the server response, not the model's wording. A cross-restaurant replacement proposal is tied to an exact dish ID and cart version; a later "yes" executes it, rechecks safety, and shows a fresh preview. Rejected partial edits are rolled back when possible, and the response always reports the actual cart. The local fallback follows simpler rules when no key is configured.

## Confirmation flow

1. `add_to_cart` validates the dish and increments the cart version.
2. `preview_order` validates all lines, latest prices, fees, ETA, budget, and restaurant state. It writes an expiring preview bound to user, cart version, restaurant, and total.
3. For totals above ₹2,000, the first preview returns a high-value challenge. A second acknowledged preview produces the confirmation ID.
4. Genie displays the preview and waits for a new affirmative user turn. It never exposes `place_order` to the language model as an automatic browsing tool.
5. `place_order` performs one transaction: revalidate cart and restaurant, verify the confirmation, write immutable order items, consume the confirmation, and clear the cart. Duplicate calls return the existing order.

The confirmation ID proves that a valid preview happened. The server cannot prove what an external MCP client displayed to its own user; Genie enforces that UX separately.

## Order lifecycle

The simulator advances each order every 15 seconds through acceptance, preparation, delivery dispatch, and completion, recording every event even if a timer was delayed. `track_order` returns the event history. Cancellation is limited to `PLACED` and `ACCEPTED`; a cancelled order never advances.

## Known boundaries

The supplied data has restaurant coordinates but eval profiles contain only a city, so delivery ETA uses a documented city center until an address coordinate is provided. SQLite suits this single-process demo; shared multi-replica deployment needs a server database. A 25-intent live Gemini eval is documented in `REQUIREMENTS_AUDIT.md`. Intermittent model stream failures are recovered through a narrower MCP-backed rules path, but their upstream cause is not yet diagnosed. Browser speech recognition availability varies when a Gemini key is not configured.
