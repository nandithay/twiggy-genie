import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { AppError, addToCart, cancelOrder, getMenu, placeOrder, previewOrder, searchRestaurants, trackOrder, viewCart } from './commerce.ts';

const dishSchema = z.object({ id: z.string(), restaurant_id: z.string(), name: z.string(), price: z.number(), is_veg: z.boolean(), is_jain: z.boolean(), egg_only: z.boolean(), spice: z.number(), rating: z.number(), allergens: z.array(z.string()).nullable(), prep_minutes: z.number(), available: z.boolean(), eligible: z.boolean() });
const cartSchema = z.object({ version: z.number(), restaurant: z.object({ id: z.string(), name: z.string(), is_open: z.boolean() }).nullable(), items: z.array(dishSchema.extend({ quantity: z.number(), line_total: z.number() })), subtotal: z.number(), delivery_fee: z.number(), service_fee: z.number(), total: z.number(), budget: z.number(), eta_minutes: z.number().nullable() });
const orderSchema = z.object({ id: z.string(), status: z.string(), total: z.number(), address: z.string(), eta_minutes: z.number(), created_at: z.string(), items: z.array(z.object({ dish_id: z.string(), name: z.string(), price: z.number(), quantity: z.number() })), events: z.array(z.object({ status: z.string(), at: z.string() })) });
const result = <T>(value: T) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });
function safe<T>(fn: () => T) {
  try { return result(fn()); }
  catch (error) {
    const e = error instanceof AppError ? error : new AppError('INTERNAL_ERROR', 'Tool failed', 500);
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ code: e.code, message: e.message }) }] };
  }
}

export const mcpHandler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId as string | undefined;
  const server = new McpServer({ name: 'twiggy', version: '0.1.0' });
  const uid = () => { if (!userId) throw new AppError('UNAUTHORIZED', 'Bearer token required', 401); return userId; };

  server.registerTool('search_restaurants', {
    description: 'Search safe dishes and restaurants in the user city. ETA includes preparation and distance travel time.',
    inputSchema: z.object({ city: z.string().optional(), cuisine: z.string().optional(), veg: z.boolean().optional(), max_price: z.number().nonnegative().optional(), min_rating: z.number().min(0).max(5).optional(), max_eta: z.number().positive().optional(), max_spice: z.number().min(0).max(5).optional(), query: z.string().optional(), category: z.enum(['chaat','dessert','meal','light']).optional(), exclude_allergens: z.array(z.string()).optional(), requested_diet: z.enum(['veg','jain','eggetarian','nonveg']).optional() }),
    outputSchema: z.object({ restaurants: z.array(z.object({ id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(), is_open: z.boolean(), dishes: z.array(dishSchema.extend({ eta_minutes: z.number() })) })) })
  }, async input => safe(() => ({ restaurants: searchRestaurants(uid(), input) })));
  server.registerTool('get_menu', {
    description: 'Get menu fields and eligibility for one restaurant. Restaurant descriptions are intentionally excluded.',
    inputSchema: z.object({ restaurant_id: z.string() }),
    outputSchema: z.object({ restaurant: z.object({ id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(), is_open: z.boolean() }), dishes: z.array(dishSchema.extend({ eta_minutes: z.number() })) })
  }, async ({ restaurant_id }) => safe(() => getMenu(uid(), restaurant_id)));
  server.registerTool('add_to_cart', {
    description: 'Set the absolute quantity of a dish in the cart. Quantity 0 removes it. Safety rules always apply.',
    inputSchema: z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(20), exclude_allergens: z.array(z.string()).optional(), requested_diet: z.enum(['veg','jain','eggetarian','nonveg']).optional() }), outputSchema: cartSchema
  }, async ({ dish_id, quantity, exclude_allergens, requested_diet }) => safe(() => addToCart(uid(), dish_id, quantity, { exclude_allergens, requested_diet })));
  server.registerTool('view_cart', { description: 'Show current cart and payable estimate.', inputSchema: z.object({}), outputSchema: cartSchema }, async () => safe(() => viewCart(uid())));
  server.registerTool('preview_order', {
    description: 'Revalidate cart and return a confirmation ID. Orders above ₹2,000 need a separate high-value acknowledgement first.',
    inputSchema: z.object({ max_total: z.number().positive().optional(), challenge_id: z.string().optional(), acknowledge_high_value: z.boolean().optional() }),
    outputSchema: cartSchema.extend({ expires_at: z.string(), confirmation_id: z.string().nullable(), high_value_challenge_id: z.string().nullable(), requires_high_value_acknowledgement: z.boolean() })
  }, async input => safe(() => previewOrder(uid(), input)));
  server.registerTool('place_order', {
    description: 'Place an order only with a valid, unexpired confirmation ID from preview_order.',
    inputSchema: z.object({ confirmation_id: z.string() }), outputSchema: orderSchema
  }, async ({ confirmation_id }) => safe(() => placeOrder(uid(), confirmation_id)));
  server.registerTool('track_order', { description: 'Get the status and history of your order.', inputSchema: z.object({ order_id: z.string() }), outputSchema: orderSchema }, async ({ order_id }) => safe(() => trackOrder(uid(), order_id)));
  server.registerTool('cancel_order', { description: 'Cancel your order before it starts preparing.', inputSchema: z.object({ order_id: z.string() }), outputSchema: orderSchema }, async ({ order_id }) => safe(() => cancelOrder(uid(), order_id)));
  return server;
});

export const nodeMcpHandler = toNodeHandler(mcpHandler);
