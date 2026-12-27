import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

test('seed, auth, MCP safety and confirmation flow', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'twiggy-test-'));
  process.env.DATABASE_PATH = join(temp, 'test.sqlite');
  delete process.env.GEMINI_API_KEY;
  process.env.RAILWAY_PUBLIC_DOMAIN = 'twiggy-test.up.railway.app';
  process.env.RAILWAY_SERVICE_ID = 'twiggy-test-service';
  const { app } = await import('../server/app.ts');
  const { db } = await import('../server/db.ts');
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  process.env.PORT = String(port);
  const base = `http://127.0.0.1:${port}`;
  const post = async (path: string, body: unknown, bearer?: string) => {
    const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const healthWithHost = (host: string, origin?: string) => new Promise<number>((resolve, reject) => {
      const request = httpRequest({ hostname: '127.0.0.1', port, path: '/api/health', headers: { Host: host, ...(origin ? { Origin: origin } : {}) } }, response => {
        response.resume(); response.on('end', () => resolve(response.statusCode || 0));
      });
      request.on('error', reject); request.end();
    });
    assert.equal(await healthWithHost('twiggy-test.up.railway.app', 'https://twiggy-test.up.railway.app'), 200);
    assert.equal(await healthWithHost('healthcheck.railway.app'), 200);
    assert.equal(await healthWithHost('other.example.com'), 403);
    assert.equal((db.prepare('SELECT count(*) AS n FROM restaurants').get() as { n: number }).n, 120);
    assert.equal((db.prepare('SELECT count(*) AS n FROM dishes').get() as { n: number }).n, 3000);
    const first = await post('/api/eval/token', { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    assert.equal(first.status, 201);
    const token = first.body.token as string;
    const audio = new Uint8Array(128);
    const anonymousVoice = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio });
    assert.equal(anonymousVoice.status, 401);
    const unsupportedVoice = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` }, body: 'hello' });
    assert.equal(unsupportedVoice.status, 415);
    const emptyVoice = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${token}` }, body: new Uint8Array(0) });
    assert.equal(emptyVoice.status, 400);
    const voiceWithoutKey = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${token}` }, body: audio });
    assert.equal(voiceWithoutKey.status, 503);
    const second = await post('/api/eval/token', { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    assert.notEqual(token, second.body.token);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map(x => x.name).sort(), ['add_to_cart','cancel_order','get_menu','place_order','preview_order','search_restaurants','track_order','view_cart'].sort());
    const unsafe = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND d.allergens LIKE '%peanut%' LIMIT 1").get() as { id: string };
    const rejected = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: unsafe.id, quantity: 1 } });
    assert.equal(rejected.isError, true);
    const safe = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.is_veg=1 AND d.allergens NOT LIKE '%peanut%' AND d.price_paise<30000 LIMIT 1").get() as { id: string };
    const added = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: safe.id, quantity: 1 } });
    assert.notEqual(added.isError, true);
    const placedWithoutPreview = await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'fake' } });
    assert.equal(placedWithoutPreview.isError, true);
    const previewResponse = await client.callTool({ name: 'preview_order', arguments: {} });
    assert.notEqual(previewResponse.isError, true);
    const preview = previewResponse.structuredContent as { confirmation_id: string; total: number };
    assert.ok(preview.confirmation_id);
    const placedResponse = await client.callTool({ name: 'place_order', arguments: { confirmation_id: preview.confirmation_id } });
    assert.notEqual(placedResponse.isError, true);
    const order = placedResponse.structuredContent as { id: string; status: string };
    assert.equal(order.status, 'PLACED');
    const otherClient = new Client({ name: 'other', version: '1.0.0' });
    await otherClient.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${second.body.token}` } } }));
    const stolen = await otherClient.callTool({ name: 'track_order', arguments: { order_id: order.id } });
    assert.equal(stolen.isError, true);
    const chat = await post('/api/chat', { message: 'order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian' }, second.body.token);
    assert.equal(chat.status, 200);
    assert.equal(chat.body.awaiting_confirmation, true);
    const secondUser = db.prepare('SELECT user_id FROM sessions WHERE token_hash=?').get((await import('../server/auth.ts')).hashToken(second.body.token)) as { user_id: string };
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders WHERE user_id=?').get(secondUser.user_id) as { n: number }).n, 0);
    const confirmed = await post('/api/chat', { message: 'yes' }, second.body.token);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.order.status, 'PLACED');
    const cartRead = await post('/api/chat', { message: 'Show my cart' }, second.body.token);
    assert.equal(cartRead.body.cart.items.length, 0);
    const streamed = await fetch(base + '/api/chat/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${second.body.token}` }, body: JSON.stringify({ message: 'something nice' }) });
    assert.match(streamed.headers.get('content-type') || '', /text\/event-stream/);
    const streamBody = await streamed.text();
    assert.match(streamBody, /event: text/);
    assert.match(streamBody, /event: done/);
    const expensiveUser = await post('/api/eval/token', { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const expensiveClient = new Client({ name: 'expensive', version: '1.0.0' });
    await expensiveClient.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${expensiveUser.body.token}` } } }));
    const costlyDish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.price_paise>=25000 LIMIT 1").get() as { id: string };
    await expensiveClient.callTool({ name: 'add_to_cart', arguments: { dish_id: costlyDish.id, quantity: 10 } });
    const highPreview = (await expensiveClient.callTool({ name: 'preview_order', arguments: {} })).structuredContent as { confirmation_id: string | null; high_value_challenge_id: string };
    assert.equal(highPreview.confirmation_id, null);
    assert.ok(highPreview.high_value_challenge_id);
    const challengeAttempt = await expensiveClient.callTool({ name: 'place_order', arguments: { confirmation_id: highPreview.high_value_challenge_id } });
    assert.equal(challengeAttempt.isError, true);
    const acknowledged = (await expensiveClient.callTool({ name: 'preview_order', arguments: { challenge_id: highPreview.high_value_challenge_id, acknowledge_high_value: true } })).structuredContent as { confirmation_id: string };
    assert.ok(acknowledged.confirmation_id);
    await expensiveClient.close();
    const hyderabad = await post('/api/eval/token', { diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 500 });
    const dosa = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Hyderabad' AND r.is_open=1 AND d.name LIKE '%Masala Dosa%' LIMIT 1").get() as { id: string };
    const originalCart = await post('/api/cart/items', { dish_id: dosa.id, quantity: 1 }, hyderabad.body.token);
    for (const [prompt, expected] of [
      ['i need good chat near me', /chaat options/i],
      ['what is availability', /available options/i],
      ['something sweet', /could not find any available desserts/i]
    ] as const) {
      const response = await post('/api/chat', { message: prompt }, hyderabad.body.token);
      assert.equal(response.status, 200);
      assert.match(response.body.reply, expected);
      assert.doesNotMatch(response.body.reply, /Cart preview|Masala Dosa/i);
      assert.equal(response.body.cart.version, originalCart.body.version);
      assert.equal(response.body.cart.items[0].id, dosa.id);
    }
    await otherClient.close();
    await client.close();
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
