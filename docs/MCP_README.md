# volttrade-mcp

Lets an AI chat, such as Claude Desktop or Claude Code, read VoltTrade. It works with any MCP client that can start a local program. The AI providers in Settings are separate and keep working as before.

It only reads. No tool can place an order, change a paper trade, or change a setting. It opens no port and talks only to the VoltTrade backend on this PC.

**What the chat sees:** unlike the app's own AI prompts, these tools return stock names, dates, prices, and your journal notes and news. They go to the company behind the chat you connect. Connect it only if you are fine with that.

## Set up

VoltTrade must be running (`Start VoltTrade.cmd`), and you must have created your login.

**1. Build.** Needed once, and again after an update:

```powershell
cd D:\VoltTrade\VoltTrade-BE; npm.cmd ci; npm.cmd run build
```

**2. Copy your session cookie.** Run these lines in PowerShell. A window asks for your VoltTrade username and password, and the cookie goes to the clipboard. Nothing is shown or saved.

```powershell
$login = Get-Credential -Message 'VoltTrade login'
$body = @{ username = $login.UserName; password = $login.GetNetworkCredential().Password } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:4000/api/auth/login -Method Post -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -SessionVariable vt | Out-Null
$vt.Cookies.GetCookies('http://127.0.0.1:4000')['vt_session'].Value | Set-Clipboard
```

The cookie works for 7 days. Then do steps 2 and 3 again. Treat it like a password: whoever has it can use VoltTrade on this PC.

**3. Add the server to your chat app.**

Claude Desktop: Settings, Developer, Edit Config opens `claude_desktop_config.json`. Add this, paste the cookie, and restart Claude Desktop completely:

```json
{
  "mcpServers": {
    "volttrade": {
      "command": "node",
      "args": ["D:\\VoltTrade\\VoltTrade-BE\\dist\\mcp\\main.js"],
      "env": {
        "VOLTTRADE_API_URL": "http://127.0.0.1:4000/api",
        "VOLTTRADE_SESSION_COOKIE": "paste-the-cookie-here"
      }
    }
  }
}
```

Claude Code, with the cookie still on the clipboard:

```powershell
claude mcp add --scope user --env "VOLTTRADE_SESSION_COOKIE=$(Get-Clipboard)" --transport stdio volttrade -- node D:\VoltTrade\VoltTrade-BE\dist\mcp\main.js
```

To replace an old cookie there, run `claude mcp remove --scope user volttrade` first.

Any other client: command `node`, argument the full path of `dist\mcp\main.js`, and the two settings below. Do not use `npm run mcp` as the command. npm prints its own lines first, and they break the protocol. `npm run mcp` is only for a quick look: it should say `volttrade-mcp is ready`. Stop it with Ctrl+C.

| Setting | Meaning |
|---|---|
| `VOLTTRADE_SESSION_COOKIE` | The cookie, with or without `vt_session=` in front |
| `VOLTTRADE_API_URL` | Default `http://127.0.0.1:4000/api`. Only an address on this PC is accepted |

## Tools

| Tool | Reads | Options |
|---|---|---|
| `get_status` | Last day with prices, problems, warnings | |
| `get_day_summary` | The last day: patterns, trades, stopped bots | |
| `get_stocks` | Nifty 50 latest closes | |
| `get_candles` | Daily candles of one stock | `symbol`, `limit` (100), `before`, `tf` |
| `get_active_patterns` | Patterns, newest first | `symbol`, `pattern`, `status` (`OPEN`), `minScore`, `limit` (50), `tf` |
| `get_pattern_shape` | The points of one pattern | `id`, or `symbol` for its newest pattern |
| `get_bot_accounts` | All bots side by side | |
| `get_bot_details` | One bot: decisions with reasons, trades, self-check | `id`, `symbol`, `action`, `limit` (30) |
| `get_bot_compare` | AI bots on the same patterns | |
| `get_journal` | Your own paper trades and summary | |
| `get_backtests` | Saved backtests | |

- `tf` accepts only `1d`, because the app has only daily candles.
- `status` can also be `WAITING`, `ACTIVE`, `TARGET`, `STOP`, `TIMEOUT`, `NOT_ENTERED`, or `ALL`.

## Not built: `submit_paper_decision`

The backend has no route that accepts a `TAKE` or `SKIP` from outside. A bot asks its own brain and moves on through the days by itself. A good version needs a new kind of bot that waits for an outside answer, and a rule for what happens when no answer comes. That changes the core of the bot, so it is left for later.

## Try it on historical data

This uses a separate, temporary data folder, never your own. Close VoltTrade first, because it uses the same port.

```powershell
cd D:\VoltTrade\VoltTrade-BE
$env:DATA_DIR = Join-Path $env:TEMP 'volttrade-mcp-test'; $env:BACKUP_DIR = "$env:DATA_DIR\backups"
npm.cmd run start:prod
```

An empty folder is filled with the prices through 24 December 2026 from `docs/agent-handoff/data/adjusted-1d-fixture.json`. Open the app or call `/api/auth/setup` to create a login for this folder, then follow steps 2 and 3. Close that PowerShell window afterwards, so the settings do not stay.

## When it does not work

| Message | What to do |
|---|---|
| VoltTrade is not running | Start VoltTrade |
| VoltTrade needs a login | The cookie is wrong or older than 7 days. Repeat steps 2 and 3 |
| The server does not start | Run step 1 again, and check the path. The chat app's MCP log shows the reason |
