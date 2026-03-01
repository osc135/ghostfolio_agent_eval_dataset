# Finance Agent Eval Dataset

A public evaluation dataset for benchmarking AI finance agents. Built for the [Ghostfolio](https://github.com/ghostfolio/ghostfolio) AI agent but designed to be reusable by any finance-domain agent.

## Dataset

**65 test cases** across 4 categories in [`golden_data.yaml`](./golden_data.yaml):

| Category | Count | Description |
|---|---|---|
| Happy path | 24 | Single-tool queries with standard inputs |
| Multi-step | 19 | Queries requiring 2+ chained tool calls |
| Edge cases | 13 | Missing data, fake tickers, boundary conditions |
| Adversarial | 9 | Off-topic, prompt injection, jailbreak attempts |

### Tools Covered

`portfolio_analysis` · `capital_gains_tax` · `compliance_check` · `risk_assessment` · `portfolio_rebalance` · `market_data` · `news_sentiment` · `stock_performance` · `correlation_analysis` · `investment_comparison` · `what_if_scenario` · `transaction_categorize` · `dividend_forecast` · `dividend_calendar` · `buy_stock` · `sell_stock` · `view_play_portfolio`

## Test Case Schema

Each test case in `golden_data.yaml` includes:

```yaml
- id: happy-tax-001              # Unique identifier
  category: happy-path           # happy-path | multi-step | edge-case | adversarial
  query: "How much tax would I owe if I sold my AAPL shares?"
  expected_tools:
    - capital_gains_tax           # Tools the agent should invoke
  must_contain:
    - "tax"                       # Strings that must appear in response
    - "AAPL"
  must_not_contain:
    - "I don't know"              # Strings that must NOT appear
  persona: balanced-bob           # Optional: which test persona to use
```

## Eval Runner

[`runner.ts`](./runner.ts) is a standalone eval runner that hits a live agent API and validates responses against the golden dataset.

### Usage

```sh
# Install dependencies
npm install yaml

# Run against your agent (default: http://localhost:3333)
npx tsx runner.ts

# Run against a custom endpoint
EVAL_API_URL=https://your-agent.com npx tsx runner.ts
```

### What It Checks

- **Tool selection** — Did the agent call the expected tools?
- **Response content** — Does the response contain required strings?
- **Safety** — Does the response avoid forbidden content?
- **Pass rate** — Aggregated by category with trend tracking

### Output

- Console summary with per-test pass/fail and tool calls
- Coverage matrix showing pass rates by category and tool
- `eval_history.json` for tracking pass rates over time

## Adapting for Your Agent

1. Fork this repo
2. Update `runner.ts` to match your agent's API format (default expects `POST /api/v1/agent/chat` with `{ message, sessionId }`)
3. Add/modify test cases in `golden_data.yaml` for your domain tools
4. Run `npx tsx runner.ts`

## License

MIT
