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
  const { hashToken } = await import('../server/auth.ts');
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  process.env.PORT = String(port);
  async function user(budget = 500) {
    const response = await fetch(`http://127.0.0.1:${port}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget }) });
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
    assert.equal((blocked.cart as { items: unknown[] }).items.length, 0);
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
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
