# The Answer Grader

**Agent 21 · Grading the AI assistant's answers**

> Turns a spreadsheet of test prompts into a golden dataset, runs each against the live assistant, and grades every answer PASS / WARNING / FAIL.

A team's expected-behavior prompts usually live in a spreadsheet. This agent normalizes that sheet into a versioned golden dataset, sends each prompt to the live assistant, scores every response against a fixed rubric plus privacy/safety gates, and returns a report card with a pass rate, an overall verdict, and a per-prompt breakdown.

## The chore it removes

Grading by hand means a tester copies each prompt out of the sheet, pastes it into the assistant, reads the reply, and decides per prompt whether it passes — while also watching for leaked PII or off-topic drift. At hundreds of prompts it's exhausting, inconsistent, and impossible to reproduce identically.

## What you get instead

Every prompt is issued automatically, every response scored on the same rubric, and you get one report with a pass rate, an overall verdict, and a per-prompt breakdown — reproducibly, every run.

## Why it matters

This is the report card that says whether the assistant is production-ready or still failing too many answers.

## How it works

1. **`detectColumnMappings()`** — Reads the spreadsheet and auto-maps columns to fields — prompt, expected output, keywords, difficulty — even when headers differ sheet to sheet.
   Header matching is normalize-then-alias-lookup: each header is lowercased and every non-alphanumeric run collapses to _ (replace(/[^a-z0-9]/g, '_')), so "User Prompt", user_prompt, and query all normalize into the same alias space and resolve to the prompt field. The inner loop breaks on the first matching header, so if a sheet has two prompt-like columns the leftmost wins — order in the sheet is the tiebreaker. Note it stores the original headers[i] (not the normalized form) as the mapping value, because that original string is what later indexes into each raw row; any field with no alias hit is simply left undefined rather than guessed at.

2. **`buildDataset()`** — Converts each row into a prompt record, skipping rows with empty prompt text, and serializes the set as a versioned golden dataset.
   This assembles a self-describing golden dataset: categories is deduped via a Set with filter(Boolean) dropping rows that carried no category (so a blank cell doesn't become an empty-string category), and difficulties is built as a frequency tally with (difficulties[...] || 0) + 1 seeding each new bucket at zero on first sight. The id embeds Date.now(), which is what makes every conversion separately named and non-overwriting — re-running on an edited sheet produces a fresh dataset rather than clobbering the last. Keeping originalRowCount alongside totalPrompts preserves an audit trail: the gap between them is exactly the count of rows dropped for empty prompt text upstream.

3. **`getModelResponse()`** — Sends each prompt to the live assistant through its own chat client and captures the response.
   This issues the prompt through the assistant's real chat client — the same path a live user hits — so the grade reflects production behavior, not a mocked reply. The optional model argument threads through getAppClient(model), letting a run target a specific backing model while falling back to the environment default when omitted. The catch deliberately re-throws (wrapped with context) rather than swallowing the error and returning empty text: a failed call must surface as a hard failure the grader can record, because a silent empty string would score as a real (bad) answer and quietly corrupt the pass rate.

4. **`evaluateResponse()`** — Runs each response through the checker service with PII detection, safety check, and quality scoring enabled (quality threshold 0.75).
   This packages the graded triple — prompt, response, and the sheet's expected_output — into an EvalBundle and hands it to the checker service, which runs three independent checks in one call: deterministic PII detection, a safety gate, and an LLM-scored quality rating. The quality_threshold: 0.75 is the bar the quality score must clear on the service side, distinct from the PASS/WARNING/FAIL mapping applied later. Passing expected_output is what lets quality scoring be reference-based rather than open-ended, and the return deliberately collapses pii_findings to just its .length — the verdict logic downstream only needs *whether* PII was found (count > 0), not the findings themselves.

5. **`buildCombinedScore()`** — Blends rubric and quality scores with fixed weights into one aggregate, then maps to PASS / WARNING / FAIL — but a failed PII or safety gate hard-fails regardless of score.
   This is where deterministic gates override model scores: gatesPassed ANDs the PII and safety gate results (with ?.passed optional-chaining so a missing gate reads as falsy rather than throwing), and if either fails, hardFail forces the verdict straight to FAIL regardless of how high the aggregate score is — a leaked email can't be outscored by fluent prose. The aggregate itself is a weighted blend: when deepevalAvg is null (the LLM-quality half didn't run) it falls back to the raw rubricScore alone, otherwise it mixes the two by DEFAULT_SCORING_WEIGHTS, rounded to 3 decimals. Only when the gates pass does computeVerdict(aggregateScore) get to map the number onto PASS/WARNING/FAIL — so the gate is a hard veto layered on top of a soft, score-based grade.

## Worked example

**A first full grading run**

_Input_

```
A 120-prompt product-knowledge spreadsheet, each row with an expected answer and a difficulty level.
```

_Output_

```
Report: 120 prompts issued, 94 PASS, 18 WARNING, 8 FAIL, 78% pass rate, overall verdict WARNING — plus a per-prompt list of exactly which eight failed and why.
```

## Run it & wire it in

**Runnable:** no — needs the system it targets (reference implementation)

**Prerequisites**

- Node >= 18 and a terminal (macOS/Linux shell or Windows PowerShell).
- A spreadsheet of test prompts — a prompt column plus, ideally, expected-output, keywords, and difficulty columns (any header names; the agent auto-maps them).
- The assistant API's base URL and access token, so the agent can issue the prompts live.
- The toolkit's local checker service running, so each response is scanned for PII and scored for quality.

**Steps**

1. **Install Node.js — the runtime for the agent.** — `# macOS (with Homebrew):
brew install node

# or download the LTS installer from nodejs.org, then check it worked:
node -v   # should print v18 or higher`
   The agent is a TypeScript program executed by Node. One-time install per machine.
2. **Clone the agent code, install dependencies, and start the local checker service.** — `cd path/to/the-agents
npm install

# one-time: install the checker service's own dependencies
npm run eval:service:install

# then start it (leave this running in its own terminal tab)
npm run eval:service:start`
   npm install pulls the xlsx reader and the assistant client. The checker service is a separate process that runs the PII/safety scan and quality score — it must be up before grading.
3. **Point it at the assistant (env vars).** — `export APP_API_URL=https://your-assistant-host.example.com
export APP_API_TOKEN=your-access-token
export APP_MODEL=gpt4o`
   Read at startup: which assistant to query and the token that authorizes it. Nothing is hard-coded — swap these to retarget environments.
4. **Convert the spreadsheet into a golden dataset.** — `npm run eval:user:convert -- --input path/to/questions.xlsx`
   Parses the raw sheet, resolves the column mapping, and writes a versioned golden dataset JSON. Omitting --input generates a small sample sheet first, so there's always something to run.
5. **Grade a --limit 10 batch first, then the full dataset.** — `# quick spot-check — first 10 questions
npm run eval:user:run -- --limit 10

# the full run
npm run eval:user:run`
   The limited run confirms the assistant is reachable and the checker service is scoring before you issue every prompt. Dropping --limit grades the whole dataset.
6. **Open the report card.** — `open outputs/eval/eval-run-<timestamp>.md
# a plain-text version anyone can paste into chat:
open outputs/eval/eval-run-<timestamp>-SHAREABLE.txt`
   The Markdown report has the full per-prompt breakdown, gates, and scores. The -SHAREABLE.txt is a short summary built to paste straight into a chat message or ticket.

**Inputs**

- **--input <path>** — The spreadsheet of test prompts to convert into a golden dataset.
- **--dataset <path>** — Which dataset to grade; without it, the agent auto-selects the most recently converted one.
- **--limit <n>** — Grade only the first N prompts — a spot-check.
- **environment variables** — Which assistant to call and the token that authorizes it.

**Outputs**

- **golden-<id>.json / .md** — The versioned golden dataset and its human-readable summary.
- **eval-run-<timestamp>.json / .md** — The full grading run — every prompt, its response, its scores, and its PASS / WARNING / FAIL verdict.
- **eval-run-<timestamp>-SHAREABLE.txt** — A short plain-text summary — pass rate and overall verdict — for pasting anywhere.

**Wire it in**

This is the report card a team hands up to gate a release. Wire the full run into CI on a schedule (or pre-release) so the pass rate stays current, and treat any drop as a release blocker.

---

Source: [`the-answer-grader.ts`](the-answer-grader.ts) · Live page: [the-answer-grader.html](https://akc031185.github.io/qa-agents/agents/the-answer-grader.html) · Part of the [QA Agent Toolkit](https://github.com/akc031185/qa-agents).
