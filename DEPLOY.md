# Deploy Twiggy Genie on Railway Free

Railway currently offers a $0 Free plan with $5 of resource usage each month, one 0.5 GB persistent volume, and a free `*.up.railway.app` domain. That fits this single-container app and its small SQLite dataset. Services sleep after 5–10 minutes without outbound traffic and stop for the rest of the billing cycle if the $5 allowance runs out. Read Railway's [current Free plan](https://docs.railway.com/pricing/free-plan) before signing up.

This deployment uploads the local project directly. You do **not** need to publish a GitHub repository or install Docker on your Mac. The Railway builder uses the root `Dockerfile`.

## 1. Verify locally

From the VS Code terminal:

```bash
cd /Users/nandu/Desktop/Twiggy
npm run build
npm test
```

## 2. Create the Railway project

Install the [Railway CLI](https://docs.railway.com/cli) and run the interactive local deploy:

```bash
brew install railway
railway up
```

Sign in when prompted and create a new project and service. The first deploy sets up the service. Do **not** create accounts or orders yet: its database is temporary until you attach a volume. [Railway CLI uploads the local directory](https://docs.railway.com/cli/up), respecting `.gitignore` and `.railwayignore`, so `.env`, local data, and unrelated PDFs are not sent.

## 3. Add persistent storage and Gemini settings

Open the project dashboard:

```bash
railway open
```

In the project dashboard, right-click an empty part of the canvas (or press `⌘K`) and choose **Create Volume**. Connect it to the Twiggy service and enter `/app/data` as the **mount path**. The service has only one volume, so no database service is needed.

The Dockerfile intentionally has no `VOLUME` instruction. Railway requires volumes to be attached to the service instead of declared in the Dockerfile.

Select the Twiggy service, open **Variables**, and use **New Variable** to enter each row below. Review and **Deploy** the staged changes:

| Variable | Value |
| --- | --- |
| `DATABASE_PATH` | `/app/data/twiggy.sqlite` |
| `GEMINI_API_KEY` | Your Gemini API key; enter it as a secret |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite`, or a model available to your key |
| `NODE_ENV` | `production` |

`PORT` is supplied by Railway. `GEMINI_VOICE_MODEL` is optional if you need a different audio-capable model. Keep your Gemini key on the server, never in the React app. The Free plan's [volume limit is 0.5 GB](https://docs.railway.com/volumes/reference); the bundled seed dataset is under 1 MB, but orders will grow over time.

## 4. Add a public HTTPS domain

From the VS Code terminal, generate Railway's free domain:

```bash
railway domain
```

In the Twiggy service's **Settings → Deploy**, set **Healthcheck Path** to `/api/health`. The app already recognizes Railway's generated hostname and `healthcheck.railway.app`. Redeploy after adding the volume, variables, and domain:

```bash
railway up
```

## 5. Verify the app and MCP endpoint

Replace `YOUR_DOMAIN` with the hostname from `railway domain`:

```bash
curl https://YOUR_DOMAIN/api/health
curl https://YOUR_DOMAIN/api/agent/status
```

The health response should be `{"ok":true}`; the agent status should report `"mode":"gemini"`. Open `https://YOUR_DOMAIN` in a browser, create an account, and test a chat request. The MCP endpoint is `https://YOUR_DOMAIN/mcp`.

For MCP Inspector, create a separate test token:

```bash
curl -X POST https://YOUR_DOMAIN/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Hyderabad","budget":500}'
```

Use `Authorization: Bearer TOKEN` in the MCP client. Test a search, cart edit, preview, and placement with the returned confirmation ID.

## Free-plan limits and troubleshooting

- **The trial ends:** New accounts begin on a one-time trial. When it ends, choose the **Free** plan on Railway's Plans page and redeploy. Do this promptly and back up your SQLite data; Railway [documents a retention limit for volumes made during Trial](https://docs.railway.com/pricing/free-plan).
- **The service sleeps:** The first request after 5–10 minutes of outbound inactivity wakes it. This can add latency to the first chat or MCP call. Railway's Free plan is not an always-on service.
- **Gemini calls fail on a new account:** An unverified account can be on a [Limited Trial with restricted outbound network access](https://docs.railway.com/pricing/free-plan). A health response and `mode: gemini` only show that the key is configured; send an actual chat request to confirm that Gemini is reachable. Use Railway's verification flow if necessary.
- **HTTP 403:** Check the generated domain. If needed, set `PUBLIC_HOST` to the hostname only, without `https://`, and redeploy.
- **Accounts disappear:** Check that the volume is mounted at `/app/data` and `DATABASE_PATH` has the value above.
- **Usage allowance runs out:** Railway stops the service until the next billing cycle. Check usage in the dashboard before your evaluation.

No Railway deployment or GitHub publication has been performed for you.
