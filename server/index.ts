import { app } from './app.ts';
import { advanceOrders } from './commerce.ts';

const port = Number(process.env.PORT || 3000);
app.listen(port, '0.0.0.0', () => console.log(`Twiggy API listening on http://127.0.0.1:${port}`));
setInterval(() => advanceOrders(), 5000).unref();
