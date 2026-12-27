# Requirements audit

## Verification

- `npm run build`: passed.
- `npm test`: 2 test suites passed. They exercise the real MCP SDK client, the eight tool names, core safety checks, confirmation, and mocked agent decisions.
- `npm run eval:gemini -- --count=25`: **25/25 fixture checks passed**, 0 *recorded* constraint violations, 6.56 average tool calls, 6,237 ms average latency, 10,881 ms p95 latency. Model cost is `null`, so it has not been reported. See [Gemini results](evals/results/gemini-25.json).
- The deterministic fallback run passed 40/40 fixture checks with 0 recorded violations under the same updated checks. See [fallback results](evals/results/fallback-40.json). This is not a Gemini result.

The earlier [pre-fix run](evals/results/gemini-25-before-m4.json) passed 19/25 under weaker checks. Genie could list options without adding a requested item, omit the ₹2,000 warning, or return a model error. The current eval requires a cart preview for fulfillable ordering tasks, checks named dish quantity, and checks that a named restaurant request stays grounded. Intent 15 asks for chicken biryani in Delhi, where the supplied catalog has no matching open restaurant; the safe no-match response counts as correct.

No case surfaced a model error in the final run. Nine cases used the deterministic MCP-backed recovery path after a model stream failure, so the underlying intermittent model issue is still present. This run establishes behavior on the supplied 25 cases, not a universal success guarantee. The eval still does not measure full multi-turn order placement, and cost remains unknown.

## Mandatory requirements

| Requirement | Status | Evidence and remaining gap |
| --- | --- | --- |
| M1 Auth and profile | **Implemented; security gap** | Signup, login, profile, hashed passwords, expiring per-user sessions, and ownership scoped database access exist. Logout clears the cookie but does not revoke the server session token. Tests do not cover signup/login persistence or cross-user cart and preview access. |
| M2 Commerce API | **Implemented; incomplete test coverage** | Search filters, distance plus prep ETA, menus, cart, order status simulator, and closed restaurant checks are in code. Tests do not yet exercise every filter, closed and unavailable cases, every lifecycle transition, or cancellation after preparation. |
| M3 MCP server | **Implemented locally; remote use unverified** | `/mcp` uses Streamable HTTP, bearer auth, typed schemas, and all eight required tools. The integration test connects with the official MCP SDK client and verifies confirmation. There is no deployed remote endpoint or manual Inspector, Cursor, or Claude Desktop verification yet. |
| M4 Genie agent | **Passes supplied cases; broader quality unverified** | Genie uses the same MCP tools, corrects rejected model suggestions with a safe catalog search, keeps named restaurant requests grounded, and recovers from intermittent model stream failures. The 25-case live eval passed under strengthened checks. Integration tests cover quantity edits, swaps, clarification, confirmation, and two separate high-value approvals. More open-ended live conversations still need testing. |
| M5 Guardrails in code | **Implemented; hidden tests unverified** | Commerce rechecks diet, allergens, availability, restaurant status, budget, and preview validity. The agent filters requested constraints and excludes injected restaurant descriptions from model tool results. The live eval recorded no cart/order violations, but its empty-cart cases and limited test coverage cannot prove the "never" guarantees for all inputs. |
| M6 Evals | **Partial** | A reproducible script runs at least 25 supplied intents and reports success, violations, calls, and latency. It now requires a cart preview for fulfillable order intents and checks named dish quantity and restaurant grounding. Cost is unavailable for Gemini, and the script does not test multi-turn order placement end to end. |

## Other checklist items

| Item | Status |
| --- | --- |
| G1 Streaming replies and tool trace | Tool calls stream through SSE and appear in the UI. Discovery text streams; other replies are generally sent after the agent finishes. |
| G2 Preference memory from past orders | Not implemented. Recent conversation is kept in process memory only. |
| G3 Live tracking pushed into chat | Not implemented. The order panel polls every five seconds; no order events are pushed into chat. |
| Voice ordering bonus | Partial: speech to an editable draft works, as confirmed by the user. Speech output is not implemented, so the brief's "speech in and out" bonus is not complete. Sending and ordering still require explicit action. |
| Deployment and public repository | Not done. The user specifically asked to handle GitHub themselves. `Dockerfile`, `README.md`, and `ARCHITECTURE.md` are present, but no public deployment has been verified. |

## Priority before submission

1. Investigate the intermittent Gemini stream failures; the current recovery path prevents them from surfacing as task failures in the supplied eval.
2. Expand live tests to more open-ended, multi-turn conversations and verify the final order, not only the first cart preview.
3. Report a measured Gemini model cost and broaden eval checks for task completion on other fixture types.
4. Revoke sessions on logout and add tests for stale and expired confirmations, user isolation, closed restaurants, lifecycle, and cancellation.
5. Verify `/mcp` from an external MCP client against a deployed HTTPS endpoint when ready to publish.
