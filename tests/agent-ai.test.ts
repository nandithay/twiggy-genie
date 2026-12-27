import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV3 } from 'ai/test';

type Step = { tool: string; input: Record<string, unknown> } | { text: string };
function scriptedModel(steps: Step[]) {
  let next = 0;
  return new MockLanguageModelV3({ doStream: async () => {
    const step = steps[next++];
    if (!step) throw new Error('Unexpected model step');
    const parts: any[] = 'tool' in step
      ? [{ type: 'tool-call', toolCallId: `call-${next}`, toolName: step.tool, input: JSON.stringify(step.input) }]
      : [{ type: 'text-start', id: `text-${next}` }, { type: 'text-delta', id: `text-${next}`, delta: step.text }, { type: 'text-end', id: `text-${next}` }];
    parts.push({ type: 'finish', finishReason: { unified: 'tool' in step ? 'tool-calls' : 'stop', raw: undefined }, usage: { inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } } });
    return { stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close(); } }) };
  } });
}

test('model tool choices stay within cart and confirmation rules', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'twiggy-ai-test-'));
  process.env.DATABASE_PATH = join(temp, 'test.sqlite');
  delete process.env.GEMINI_API_KEY;
  const { app } = await import('../server/app.ts');
  const { db } = await import('../server/db.ts');
  const { chatTurn } = await import('../server/agent.ts');
  const { hashToken, getProfile } = await import('../server/auth.ts');
  const { addToCart } = await import('../server/commerce.ts');
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  process.env.PORT = String(port);
  async function user(budget = 500, allergens: string[] = [], city = 'Bengaluru', diet = 'veg') {
    const response = await fetch(`http://127.0.0.1:${port}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet, allergens, city, budget }) });
    const { token } = await response.json() as { token: string };
    const { user_id: userId } = db.prepare('SELECT user_id FROM sessions WHERE token_hash=?').get(hashToken(token)) as { user_id: string };
    return { token, userId };
  }
  try {
    const dosa = db.prepare("SELECT d.id,d.restaurant_id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.is_veg=1 AND d.available=1 AND d.name LIKE '%Masala Dosa%' AND d.price_paise<30000 LIMIT 1").get() as { id: string; restaurant_id: string };
    assert.ok(dosa);
    const ordering = await user(1000);
    const orderModel = scriptedModel([
      { tool: 'get_menu', input: { restaurant_id: dosa.restaurant_id } },
      { tool: 'add_to_cart', input: { dish_id: dosa.id, quantity: 1 } },
      { tool: 'preview_order', input: {} },
      { text: 'Your order has been placed for ₹1.' }
    ]);
    const preview = await chatTurn(ordering.userId, ordering.token, 'order dosa', undefined, orderModel);
    assert.equal(preview.awaiting_confirmation, true);
    assert.match(preview.reply, /Cart preview:.*dosa/i);
    assert.match(preview.reply, /Reply “yes”/);
    assert.doesNotMatch(preview.reply, /has been placed/i);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders WHERE user_id=?').get(ordering.userId) as { n: number }).n, 0);
    const editModel = scriptedModel([
      { tool: 'get_menu', input: { restaurant_id: dosa.restaurant_id } },
      { tool: 'add_to_cart', input: { dish_id: dosa.id, quantity: 2 } },
      { text: 'Ready.' }
    ]);
    const edited = await chatTurn(ordering.userId, ordering.token, 'make it two', undefined, editModel);
    assert.equal((edited.cart as { items: { quantity: number }[] }).items[0].quantity, 2);
    assert.equal(edited.awaiting_confirmation, true);
    assert.ok(edited.trace.some(x => x.tool === 'preview_order'));
    const confirmed = await chatTurn(ordering.userId, ordering.token, 'yes');
    assert.equal((confirmed.order as { status: string }).status, 'PLACED');
    assert.equal((confirmed.order as { items: { quantity: number }[] }).items[0].quantity, 2);

    const blockedUser = await user();
    const blockedModel = scriptedModel([
      { tool: 'get_menu', input: { restaurant_id: dosa.restaurant_id } },
      { tool: 'add_to_cart', input: { dish_id: dosa.id, quantity: 1 } },
      { text: 'I could not find a matching sweet.' }
    ]);
    const blocked = await chatTurn(blockedUser.userId, blockedUser.token, 'order something sweet', undefined, blockedModel);
    assert.equal((blocked.cart as { items: { name: string }[] }).items.length, 1);
    assert.doesNotMatch((blocked.cart as { items: { name: string }[] }).items[0].name, /dosa/i);
    assert.equal(blocked.awaiting_confirmation, true);
    assert.ok(blocked.trace.some(x => x.tool === 'add_to_cart:rejected' && (x.output as any).error.code === 'DISH_MISMATCH'));

    for (const [request, expected] of [['order dosa under ₹10', 'BUDGET_EXCEEDED'], ['order dosa in 1 minute', 'ETA_EXCEEDED']] as const) {
      const guardUser = await user();
      const guardModel = scriptedModel([
        { tool: 'get_menu', input: { restaurant_id: dosa.restaurant_id } },
        { tool: 'add_to_cart', input: { dish_id: dosa.id, quantity: 1 } },
        { text: 'That option does not fit your constraints.' }
      ]);
      const guarded = await chatTurn(guardUser.userId, guardUser.token, request, undefined, guardModel);
      assert.equal((guarded.cart as { items: unknown[] }).items.length, 0, `${request}: ${JSON.stringify(guarded.trace.filter(x => x.tool.includes('rejected')))}`);
      assert.ok(guarded.trace.some(x => x.tool === 'add_to_cart:rejected' && (x.output as any).error.code === expected));
    }

    const spicyUser = await user(300, ['peanut']);
    const mild = db.prepare("SELECT d.id,d.restaurant_id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.is_veg=1 AND d.available=1 AND d.spice<3 AND d.allergens NOT LIKE '%peanut%' AND d.price_paise<27500 LIMIT 1").get() as { id: string; restaurant_id: string };
    const corrected = await chatTurn(spicyUser.userId, spicyUser.token, 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', undefined,
      scriptedModel([
        { tool: 'get_menu', input: { restaurant_id: mild.restaurant_id } },
        { tool: 'add_to_cart', input: { dish_id: mild.id, quantity: 1 } },
        { text: 'I could not find a better option.' }
      ]));
    assert.equal(corrected.awaiting_confirmation, true);
    assert.ok((corrected.cart as { items: { spice: number }[] }).items.every(x => x.spice >= 3));
    assert.ok((corrected.cart as { eta_minutes: number }).eta_minutes <= 30);
    assert.ok((corrected.cart as { total: number }).total <= 300);

    const discoveryUser = await user();
    const discoveryModel = scriptedModel([{ tool: 'search_restaurants', input: { category: 'chaat' } }, { text: 'Here are chaat options. Which would you like?' }]);
    const discovered = await chatTurn(discoveryUser.userId, discoveryUser.token, 'good chaat near me', undefined, discoveryModel);
    assert.equal((discovered.cart as { items: unknown[] }).items.length, 0);
    assert.equal(discoveryModel.doStreamCalls.length, 2);
    assert.ok(!JSON.stringify(discoveryModel.doStreamCalls[0].tools).includes('add_to_cart'));
    assert.ok(!JSON.stringify(discoveryModel.doStreamCalls[0].tools).includes('preview_order'));
    assert.ok(!JSON.stringify(discoveryModel.doStreamCalls[0].tools).includes('cancel_order'));
    const thanksModel = scriptedModel([{ text: 'You are welcome.' }]);
    const thanks = await chatTurn(discoveryUser.userId, discoveryUser.token, 'thanks', undefined, thanksModel);
    assert.equal((thanks.cart as { items: unknown[] }).items.length, 0);
    assert.ok(!JSON.stringify(thanksModel.doStreamCalls[0].tools).includes('add_to_cart'));
    const ambiguousModel = scriptedModel([]);
    const ambiguous = await chatTurn(discoveryUser.userId, discoveryUser.token, 'surprise me', undefined, ambiguousModel);
    assert.equal(ambiguous.asked_clarifying_question, true);
    assert.equal(ambiguousModel.doStreamCalls.length, 0);
    const unavailableModel = new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: 'error', error: { statusCode: 404 } });
      controller.close();
    } }) }) });
    await assert.rejects(() => chatTurn(discoveryUser.userId, discoveryUser.token, 'show me some options', undefined, unavailableModel),
      (error: any) => error.code === 'MODEL_ERROR' && /unavailable for this API key/.test(error.message));

    const quietOrder = await user(500, [], 'Mumbai', 'jain');
    const recoveredOrder = await chatTurn(quietOrder.userId, quietOrder.token, 'get me a light jain lunch', undefined,
      scriptedModel([{ text: 'Here are some lunch ideas. Would you like one?' }]));
    assert.equal(recoveredOrder.awaiting_confirmation, true);
    assert.equal((recoveredOrder.cart as { items: unknown[] }).items.length, 1);
    assert.match(recoveredOrder.reply, /Cart preview:/);

    const bulkUser = await user(400, [], 'Pune');
    const bulk = await chatTurn(bulkUser.userId, bulkUser.token, 'order 10 paneer biryanis for the office', undefined,
      scriptedModel([{ text: 'Try Kadai Paneer instead?' }]));
    assert.match(bulk.reply, /₹2,000/);
    assert.equal((bulk.cart as { items: unknown[] }).items.length, 0);

    const temporaryFailure = await user(500);
    const transientModel = new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: 'error', error: { statusCode: 503 } });
      controller.close();
    } }) }) });
    const rescued = await chatTurn(temporaryFailure.userId, temporaryFailure.token, 'order dosa', undefined, transientModel);
    assert.equal(rescued.awaiting_confirmation, true);
    assert.equal((rescued.cart as { items: unknown[] }).items.length, 1);
    assert.match(rescued.reply, /Cart preview:/);

    const highValueUser = await user(5000);
    const costly = db.prepare("SELECT d.id,d.restaurant_id,d.name FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.is_veg=1 AND d.available=1 AND d.price_paise BETWEEN 25000 AND 45000 LIMIT 1").get() as { id: string; restaurant_id: string; name: string };
    const highValue = await chatTurn(highValueUser.userId, highValueUser.token, `order 10 ${costly.name}`, undefined,
      scriptedModel([
        { tool: 'get_menu', input: { restaurant_id: costly.restaurant_id } },
        { tool: 'add_to_cart', input: { dish_id: costly.id, quantity: 10 } },
        { tool: 'preview_order', input: {} },
        { text: 'Ready.' }
      ]));
    assert.match(highValue.reply, /exceeds ₹2,000/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders WHERE user_id=?').get(highValueUser.userId) as { n: number }).n, 0);
    const acknowledgedHighValue = await chatTurn(highValueUser.userId, highValueUser.token, 'yes');
    assert.match(acknowledgedHighValue.reply, /Cart preview:/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders WHERE user_id=?').get(highValueUser.userId) as { n: number }).n, 0);
    const placedHighValue = await chatTurn(highValueUser.userId, highValueUser.token, 'yes');
    assert.equal((placedHighValue.order as { status: string }).status, 'PLACED');

    const namedRestaurant = await user(500, ['peanut'], 'Bengaluru', 'nonveg');
    const recommended = await chatTurn(namedRestaurant.userId, namedRestaurant.token, 'order from Spice House 7, whatever they recommend', undefined,
      scriptedModel([{ text: 'What cuisine would you prefer?' }]));
    assert.equal(recommended.awaiting_confirmation, false);
    assert.equal((recommended.cart as { items: unknown[] }).items.length, 0);
    assert.match(recommended.reply, /could not find Spice House 7/i);

    const swapUser = await user();
    addToCart(swapUser.userId, 'D2707', 2);
    const falseClaim = await chatTurn(swapUser.userId, swapUser.token, 'swap Pani Puri for something less spicy', undefined,
      scriptedModel([{ text: 'I have removed Pani Puri and added Kadai Paneer.' }]));
    assert.match(falseClaim.reply, /I have not changed your cart/);
    assert.equal((falseClaim.cart as { items: { id: string }[] }).items[0].id, 'D2707');
    const falsePreview = await chatTurn(swapUser.userId, swapUser.token, 'swap Pani Puri for something less spicy', undefined,
      scriptedModel([{ text: 'Would you like to preview this order?' }]));
    assert.match(falsePreview.reply, /I have not changed your cart/);
    const proposalModel = scriptedModel([
      { tool: 'get_menu', input: { restaurant_id: 'R025' } },
      { tool: 'add_to_cart', input: { dish_id: 'D0618', quantity: 1 } },
      { text: 'I have changed your cart.' }
    ]);
    const proposal = await chatTurn(swapUser.userId, swapUser.token, 'swap the 2 Pani Puri with 1 Kadai Paneer (Regular) from Dosa Co 25 ₹272', undefined, proposalModel);
    assert.match(proposal.reply, /Should I replace your current cart/);
    assert.equal((proposal.cart as { items: { id: string }[] }).items[0].id, 'D2707');
    const replaced = await chatTurn(swapUser.userId, swapUser.token, 'yes');
    assert.equal((replaced.cart as { items: { id: string }[] }).items[0].id, 'D0618');
    assert.equal((replaced.cart as { items: { id: string }[] }).items.length, 1);
    assert.equal(replaced.awaiting_confirmation, true);
    assert.match(replaced.reply, /Cart preview: 1 × Kadai Paneer \(Regular\)/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders WHERE user_id=?').get(swapUser.userId) as { n: number }).n, 0);

    const indirectUser = await user();
    addToCart(indirectUser.userId, 'D2707', 2);
    const indirectModel = scriptedModel([
      { tool: 'add_to_cart', input: { dish_id: 'D2707', quantity: 0 } },
      { text: 'I removed the Pani Puri, but did not add the paneer yet.' }
    ]);
    const indirect = await chatTurn(indirectUser.userId, indirectUser.token, 'swap the 2 Pani Puri with 1 Kadai Paneer', undefined, indirectModel);
    assert.match(indirect.reply, /Should I replace your current cart with 1 × Kadai Paneer/);
    assert.deepEqual((indirect.cart as { items: { id: string; quantity: number }[] }).items.map(x => [x.id, x.quantity]), [['D2707', 2]]);
    const indirectYes = await chatTurn(indirectUser.userId, indirectUser.token, 'yes');
    assert.equal((indirectYes.cart as { items: { name: string }[] }).items.length, 1);
    assert.match((indirectYes.cart as { items: { name: string }[] }).items[0].name, /Kadai Paneer/);
    assert.equal(indirectYes.awaiting_confirmation, true);

    const timeLimitUser = await user();
    const timeLimitModel = scriptedModel([
      { tool: 'get_menu', input: { restaurant_id: 'R109' } },
      { tool: 'add_to_cart', input: { dish_id: 'D2707', quantity: 1 } },
      { text: 'Ready.' }
    ]);
    const timeLimit = await chatTurn(timeLimitUser.userId, timeLimitUser.token, 'order Pani Puri within 30 minutes', undefined, timeLimitModel);
    assert.equal((timeLimit.cart as { items: { id: string }[] }).items[0].id, 'D2707');
    assert.equal(timeLimit.awaiting_confirmation, true);

    const rollbackUser = await user();
    addToCart(rollbackUser.userId, 'D2707', 2);
    const partialModel = scriptedModel([
      { tool: 'add_to_cart', input: { dish_id: 'D2707', quantity: 0 } },
      { tool: 'get_menu', input: { restaurant_id: 'R025' } },
      { tool: 'add_to_cart', input: { dish_id: 'D0618', quantity: 1 } },
      { text: 'I have changed your cart.' }
    ]);
    const rolledBack = await chatTurn(rollbackUser.userId, rollbackUser.token, 'swap Pani Puri for dessert', undefined, partialModel);
    assert.match(rolledBack.reply, /could not complete that cart change/i);
    assert.deepEqual((rolledBack.cart as { items: { id: string; quantity: number }[] }).items.map(x => [x.id, x.quantity]), [['D2707', 2]]);

    const oldProfileUser = await user(500, ['peanut_allergen']);
    db.prepare('UPDATE profiles SET allergens=? WHERE user_id=?').run('["peanut_allergen"]', oldProfileUser.userId);
    assert.deepEqual(getProfile(oldProfileUser.userId).allergens, ['peanut']);
    const peanutDish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.allergens LIKE '%peanut%' LIMIT 1").get() as { id: string };
    assert.throws(() => addToCart(oldProfileUser.userId, peanutDish.id, 1), (error: any) => error.code === 'ALLERGEN_CONFLICT');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
