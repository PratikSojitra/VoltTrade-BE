# The training file

`data/training.jsonl` holds everything an AI can learn from. It belongs to the app, not to an AI provider, so you can switch from Gemini to another AI and keep all of it. Download it in Settings, or copy it.

It has one JSON object per line. Lines are only added at the end, never changed. If the same `id` appears twice, the later line wins.

| `type` | Meaning |
|---|---|
| `meta` | First line: version and the names of the 20 inputs, in order |
| `case` | One pattern: shape, inputs, market, and its result if known |
| `result` | The result of an earlier case, added when 20 trading days have passed |
| `decision` | What a bot decided: `TAKE`, `SKIP`, or `ERROR`, with reason, provider, and model. With `brain` `EXTERNAL` an AI chat decided: `provider` is what it calls itself, its reason is kept with the bot, and `ERROR` means that no answer came in time |
| `model` | One weekly version of the app's own model |

## Case

- Prices are rescaled so the close of the pattern's day is 100. `level` is the breakout price.
- `set` is `STRICT` (the scanner; used by the rules and the AI) or `LOOSE` (more shapes; used by the trained model).
- `bars`, STRICT only: the last 60 days as `[open, high, low, close, volume]`. Volume is relative to its 20-day average.
- `result.r` is profit divided by the risk to the stop, after 0.25% costs. `null` means the trade could not open.
- `result.knownDay` is the first day the result could be known. **Never use a result for a decision before that day**, or the test is worthless.

## How an AI learns from it

- **Trained model:** fitted weekly on every finished LOOSE case.
- **Gemini, Claude, GPT, Ollama:** the app cannot train these. For each new pattern it looks up the 12 most similar finished cases, the pattern's record, and how earlier AI decisions turned out, and sends them along. Every new result improves this, whichever AI is chosen.
- **Fine-tuning elsewhere:** use STRICT cases with a result. Input: `bars`, `level`, `stop`, `target`, `market`. Label: `result.r > 0`. Train on older days and test on newer ones.

The file holds stock names and dates. The app removes them before asking an AI. Do the same if you use the file yourself, and do not publish it.
