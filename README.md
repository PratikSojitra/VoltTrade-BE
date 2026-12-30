# VoltTrade backend

Finds chart patterns in daily Nifty 50 prices, paper trades them, and learns from the results. Fake money only: it cannot place real orders.

NestJS 11, TypeScript, Node 24. **No database is needed.** Everything is saved in the `data` folder.

## Start

Easiest: double-click `Start VoltTrade.cmd` in the folder above, or run `tools/start.ps1`. By hand:

```powershell
npm ci
npm run build
npm run start:prod
```

It runs at `http://127.0.0.1:4000/api` and only this PC can reach it. Then start the frontend (`VoltTrade-FE`) and open `http://127.0.0.1:3100`. The first visit asks you to create your login.

Starting prices (2017 to 24 December 2026) load by themselves from `../docs/agent-handoff/data/adjusted-1d-fixture.json`. Without that file, connect Angel One once and the app downloads the history.

## New daily prices from Angel One

1. Sign in at https://smartapi.angelone.in and create an app. Redirect URL: `http://127.0.0.1`. If it asks for a static IP, enter your current public IP; Angel One needs it for orders, which this app never sends.
2. On "Enable TOTP", add the secret to an authenticator app. Do not save it in this project.
3. Copy `.env.example` to `.env`, fill in `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, and `ANGEL_PUBLIC_IP`, and restart.
4. After 6 PM, open the dashboard and enter your PIN and 6-digit code. This is needed once a day. Days you miss are downloaded next time.

## Free AI plans

Free plans allow only a few calls a minute, and a bot that starts months back needs hundreds. Set `AI_CALL_DELAY_MS` in `.env` and restart: for example `7000` for 10 calls a minute, or `13000` for 5. Expect it to take a while: 200 patterns at 13 seconds are about 45 minutes. When a bot has to stop, the first row in its Decisions says which limit it was. After a provider's limit it goes on by itself. Only the bots wait; Test in Settings and AI reviews do not.

- AI bots run one after another. Bots without AI do not wait for them.
- If a bot still hits the limit, choose a higher number. A refused call is sent once more by itself, and that can count too.

## Read VoltTrade from an AI chat

A local MCP server lets Claude Desktop, Claude Code, and other MCP clients read VoltTrade. See [docs/MCP_README.md](docs/MCP_README.md).

## The data folder

| File | Content |
|---|---|
| `training.jsonl` | **The one training file**: patterns, results, decisions, models. See [docs/TRAINING_FILE.md](docs/TRAINING_FILE.md) |
| `bot-accounts.json` | Paper accounts and their trades |
| `candles-1d.json` | Daily prices as the broker sent them |
| `ai-providers.json`, `app-secret` | Encrypted AI keys, and the secret that opens them |
| `journal.json`, `watchlist.json` | Your own paper trades and stock list |
| `backtests/`, `reviews.json` | Saved backtests and AI reviews |
| `backups/` | A compressed copy of these files for each of the last 14 days the app ran, without prices |
| `owner.json`, `sessions.json` | Login, as hashes only |
| `angel-session.json` | Today's Angel One session |

- **Backups** are made daily, on this same disk. Set `BACKUP_DIR` in `.env` to use another drive. Keep them private: they include your encrypted keys and the secret that opens them.
- **Restore** by stopping the app, unpacking the `.gz` files of one day, and putting them back in `data`, with `backtests` as a folder.
- **Forgot the password?** Stop the app, delete `owner.json` and `sessions.json`, and start again.
- Never commit this folder. Git ignores it.

## Splits and bonuses

Angel One does not adjust old prices. Add one line to `seed/corporate_actions.csv` (`symbol,ex_date,factor`; a 1:1 bonus or a 1:2 split has factor 2) and restart. The app checks each line at the start and names a wrong one. The dashboard warns when a stock opens more than 8% lower. After a jump of more than 18% it keeps that stock's new prices out, and all bots wait, until the day is on the list. If the price really moved that much, add the day with factor 1. A bot's trade in a stock that left the Nifty 50 closes at its last price. After a Nifty 50 change, update `seed/nifty50.csv`, `seed/angel_tokens.csv`, and `seed/index_members.csv`.

## Check the code

```powershell
npm run lint
npm test
npm run test:e2e
```

The exact numbers are checked on real prices, in `test-data/adjusted-1d-fixture.json`, a copy of the starting prices. It is not in git, because broker data must not be shared. Without it, those tests are skipped and the others use made-up prices from `tools/sample-prices.mjs`. Set `SAMPLE_PRICES=1` to try that here. GitHub does it on every push, so **run the tests on this PC too before you change the engine**.
