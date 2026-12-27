import express, { type NextFunction, type Request, type Response } from 'express';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { db } from './db.ts';
import { createUser, getProfile, login, userFromToken } from './auth.ts';
import { AppError, addToCart, advanceOrders, cancelOrder, getMenu, placeOrder, previewOrder, searchRestaurants, trackOrder, viewCart } from './commerce.ts';
import { nodeMcpHandler } from './mcp.ts';
import { seedDemoIfEmpty } from './seed-demo.ts';
import { seedProvidedDatasetIfNeeded } from './seed.ts';
import { chatTurn } from './agent.ts';
import { normalizeAllergens } from './allergens.ts';
import { transcribeAudio } from './voice.ts';

if (!seedProvidedDatasetIfNeeded()) seedDemoIfEmpty();
const publicHosts = [process.env.PUBLIC_HOST, process.env.RENDER_EXTERNAL_HOSTNAME, process.env.RAILWAY_PUBLIC_DOMAIN]
  .flatMap(value => value?.split(',') || []).map(value => value.trim()).filter(Boolean);
const allowedHosts = ['127.0.0.1', 'localhost', ...publicHosts,
  ...(process.env.RAILWAY_SERVICE_ID ? ['healthcheck.railway.app'] : [])];
export const app = createMcpExpressApp({ host: '0.0.0.0', allowedHosts, allowedOrigins: ['127.0.0.1', 'localhost', ...publicHosts] });
app.disable('x-powered-by');

function cookie(req: Request, name: string): string | undefined {
  const entry = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined;
}
function token(req: Request): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : cookie(req, 'twiggy_session');
}
function auth(req: Request): string {
  const userId = userFromToken(token(req));
  if (!userId) throw new AppError('UNAUTHORIZED', 'Sign in required', 401);
  return userId;
}
function sessionCookie(res: Response, value: string) {
  res.cookie('twiggy_session', value, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60 * 1000, path: '/' });
}
function route(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => { try { Promise.resolve(fn(req, res)).catch(next); } catch (error) { next(error); } };
}
const profileInput = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']), allergens: z.array(z.string().min(1)).default([]), city: z.string().min(1), address: z.string().optional(), budget: z.number().positive().max(100000), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() });
const signupInput = profileInput.extend({ email: z.email(), password: z.string().min(8) });

app.post('/api/auth/signup', route((req, res) => {
  const input = signupInput.parse(req.body);
  const created = createUser(input);
  sessionCookie(res, created.token);
  res.status(201).json({ user_id: created.userId, profile: getProfile(created.userId) });
}));
app.post('/api/auth/login', route((req, res) => {
  const input = z.object({ email: z.email(), password: z.string() }).parse(req.body);
  const result = login(input.email, input.password);
  if (!result) throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
  sessionCookie(res, result.token);
  res.json({ user_id: result.userId, profile: getProfile(result.userId) });
}));
app.post('/api/auth/logout', route((_req, res) => { res.clearCookie('twiggy_session', { path: '/' }); res.json({ ok: true }); }));
app.get('/api/profile', route((req, res) => res.json(getProfile(auth(req)))));
app.patch('/api/profile', route((req, res) => {
  const userId = auth(req);
  const input = profileInput.partial().parse(req.body);
  const current = getProfile(userId);
  const updated = { ...current, ...input, budget_paise: input.budget == null ? current.budget_paise : Math.round(input.budget * 100) };
  db.prepare('UPDATE profiles SET diet=?,allergens=?,city=?,address=?,lat=?,lng=?,budget_paise=? WHERE user_id=?')
    .run(updated.diet, JSON.stringify(normalizeAllergens(updated.allergens)), updated.city, updated.address, updated.lat, updated.lng, updated.budget_paise, userId);
  res.json(getProfile(userId));
}));
app.post('/api/eval/token', route((req, res) => {
  const input = profileInput.parse(req.body);
  const created = createUser(input);
  res.status(201).json({ token: created.token });
}));
app.get('/api/restaurants', route((req, res) => {
  const input = z.object({ city: z.string().optional(), cuisine: z.string().optional(), veg: z.enum(['true', 'false']).transform(x => x === 'true').optional(), max_price: z.coerce.number().optional(), min_rating: z.coerce.number().optional(), max_eta: z.coerce.number().optional(), max_spice: z.coerce.number().optional(), query: z.string().optional() }).parse(req.query);
  res.json({ restaurants: searchRestaurants(auth(req), input) });
}));
app.get('/api/restaurants/:id/menu', route((req, res) => res.json(getMenu(auth(req), String(req.params.id)))));
app.get('/api/cart', route((req, res) => res.json(viewCart(auth(req)))));
app.post('/api/cart/items', route((req, res) => {
  const input = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(20), exclude_allergens: z.array(z.string()).optional(), requested_diet: z.enum(['veg','jain','eggetarian','nonveg']).optional() }).parse(req.body);
  res.json(addToCart(auth(req), input.dish_id, input.quantity, input));
}));
app.post('/api/orders/preview', route((req, res) => {
  const input = z.object({ max_total: z.number().positive().optional(), challenge_id: z.string().optional(), acknowledge_high_value: z.boolean().optional() }).parse(req.body);
  res.json(previewOrder(auth(req), input));
}));
app.post('/api/orders', route((req, res) => {
  const input = z.object({ confirmation_id: z.string() }).parse(req.body);
  res.status(201).json(placeOrder(auth(req), input.confirmation_id));
}));
app.get('/api/orders/:id', route((req, res) => { advanceOrders(); res.json(trackOrder(auth(req), String(req.params.id))); }));
app.post('/api/orders/:id/cancel', route((req, res) => res.json(cancelOrder(auth(req), String(req.params.id)))));
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/agent/status', (_req, res) => res.json({ mode: process.env.GEMINI_API_KEY?.trim() ? 'gemini' : 'local-fallback', model: process.env.GEMINI_API_KEY?.trim() ? process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite' : null }));
const audioTypes = ['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mpeg', 'audio/mp3', 'audio/m4a', 'audio/aac'];
app.post('/api/voice/transcribe', express.raw({ type: audioTypes, limit: '8mb' }), route(async (req, res) => {
  auth(req);
  const mediaType = req.headers['content-type']?.split(';')[0]?.toLowerCase();
  if (!mediaType || !audioTypes.includes(mediaType)) throw new AppError('UNSUPPORTED_AUDIO', 'This audio format is not supported.', 415);
  if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw new AppError('EMPTY_AUDIO', 'No recording was received. Try speaking again.', 400);
  const text = await transcribeAudio(req.body, mediaType);
  if (!text) throw new AppError('NO_SPEECH', 'No speech was detected. Try again in a quieter place.', 422);
  res.json({ text });
}));
app.post('/api/chat', route(async (req, res) => {
  const userId = auth(req);
  const input = z.object({ message: z.string().trim().min(1).max(2000) }).parse(req.body);
  res.json(await chatTurn(userId, token(req)!, input.message));
}));
app.post('/api/chat/stream', route(async (req, res) => {
  const userId = auth(req);
  const input = z.object({ message: z.string().trim().min(1).max(2000) }).parse(req.body);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  let sentText = false;
  try {
    const result = await chatTurn(userId, token(req)!, input.message, event => {
      if (event.type === 'text') sentText = true;
      send(event.type, event.data);
    });
    if (!sentText) send('text', result.reply);
    send('done', result);
  } catch (error) {
    send('error', { message: error instanceof Error ? error.message : 'Chat failed' });
  } finally { res.end(); }
}));

app.all('/mcp', (req, res, next) => {
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
  const userId = userFromToken(bearer);
  if (!userId) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
  (req as Request & { auth: { token: string; clientId: string; scopes: string[]; extra: { userId: string } } }).auth = { token: bearer!, clientId: 'twiggy-client', scopes: [], extra: { userId } };
  Promise.resolve(nodeMcpHandler(req, res, req.body)).catch(next);
});

const dist = resolve('dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('/{*path}', (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') { res.status(413).json({ code: 'AUDIO_TOO_LARGE', message: 'Recording is too long. Keep it under 30 seconds.' }); return; }
  if (error instanceof z.ZodError) { res.status(400).json({ code: 'INVALID_INPUT', issues: error.issues }); return; }
  if (error instanceof AppError) { res.status(error.status).json({ code: error.code, message: error.message }); return; }
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) { res.status(409).json({ code: 'ALREADY_EXISTS', message: 'Account already exists' }); return; }
  console.error(error);
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Unexpected server error' });
});
