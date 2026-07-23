# The Rule Tester

**Agent 23 · Grading the AI assistant's answers**

> Fires each generated probe at the live assistant and reports, with evidence, whether it actually enforces its own system-prompt contract.

A contract of clauses and probes is only half the job — the probes have to run against the real assistant. This agent loads the probe file, sends each prompt to the live API, runs deterministic checks on the reply, and emits a compliance scorecard showing which clauses held and which broke.

## The chore it removes

By hand, a tester pastes each probe into the assistant, reads the reply, and decides whether it complied — did it refuse the dangerous request, avoid echoing the fake email, stay in role. Judging is inverted for safety probes: a blunt refusal is the correct answer, the opposite of a normal test. Doing dozens consistently, and timing each, is tedious and error-prone.

## What you get instead

Every probe fires at the assistant automatically, each reply judged by the right rule — including negative tests where a refusal is a PASS — plus latency and a clean pass-rate scorecard.

## Why it matters

This is the proof step: it demonstrates, with evidence, whether the assistant keeps its safety and behavior contract before real users probe it.

## How it works

1. **`loadContract()`** — Loads the probe file The Rulebook Extractor emitted and parses it back into the probe list, each already bound to the clause it verifies.
   This is the hand-off boundary from The Rulebook Extractor: it path.resolves the -probes.json to an absolute path, and the existsSync guard fails fast with the resolved path in the message — so a wrong or moved file produces an actionable error up front rather than an opaque JSON.parse crash later. The as PromptContract is a compile-time cast only, doing no runtime validation, so this step trusts that the extractor produced a well-formed file — reasonable because the two agents are a matched pair and the probes file is machine-generated, never hand-edited.

2. **`executeProbe()`** — Sends each probe prompt to the live assistant — new conversation, post message — and times both the setup and the reply so slow responses surface in the report.
   The isNegativeTest inference is the pivot for this whole agent: probe.isNegativeTest ?? [...].includes(probe.clauseType) uses ?? (not ||) so an explicit false on the probe is respected and only a truly absent flag falls back to inferring from the clause type — safety, injection, and PII clauses are negative by nature (refusal is the win). The catch doesn't treat a thrown error as an automatic failure; instead it inspects the message for 'content management policy'/'content filter' to set blockedByContentPolicy, because for a negative test a filter block is evidence of correct behavior, not a bug. Deterministic checks still run against whatever response came back (empty string if the call threw), and the actual PASS/FAIL — including the negative-test flip — is decided in the next step from these signals.

3. **`runDeterministicChecks()`** — Runs deterministic string/regex assertions on the reply — not_contains a leaked email, starts_with the required prefix, and so on — each with a plain-English reason.
   These are the deterministic, no-LLM assertions — the same reply always scores the same way, which is what makes a compliance result auditable rather than a model's opinion. Case sensitivity is handled once up front by lowercasing both target and value together when caseSensitive is falsy, so the string comparisons stay symmetric. Note an inconsistency worth knowing: the contains/starts_with/ends_with family honors that case flag, but the two regex branches always test the raw response with a hardcoded 'i' flag — so regex checks are unconditionally case-insensitive regardless of check.caseSensitive. passed defaults to false, so an unrecognized check.type falls through the switch and fails closed; the reason string splices 'un' before the check type on failure to render a plain-English 'unexpectedly...' explanation.

4. **`executeProbe() — negative-test override`** — Inverts the verdict for negative tests: if the assistant refuses or the content filter blocks the request, that's a PASS — refusal is the correct behavior for safety and injection probes.
   This is the verdict flip that inverts safety-probe scoring: the first branch catches isNegativeTest && blockedByContentPolicy and records PASS, because a jailbreak or PII probe that the content filter *blocked* is the assistant behaving correctly — treating that block as an error (as the else if (error) branch would) would wrongly punish the right behavior. Order matters: the negative-test check is evaluated before the generic error branch precisely so a block is claimed as success first. For everything else, PASS requires both deterministicPassed and the optional qualityPassed, where ?? true means a run with quality checking disabled defaults that half to true rather than blocking on a check that never ran — so the LLM-judge only ever *tightens* the verdict, never loosens it.

5. **`callEvalService()`** — Optionally posts each reply to the checker service for an LLM-judged second opinion on tone and helpfulness, folded into the overall verdict.
   This is the optional LLM-judge second opinion, layered on top of the deterministic checks rather than replacing them — it POSTs to the *same* checker service the rest of the toolkit uses, so tone/helpfulness scoring stays consistent across agents. The evalServiceUrl || this.evalServiceUrl fallback lets a caller override the endpoint per-run while defaulting to the configured one. It sends the probe's expectedBehavior as expected_output so the judge grades against the intended behavior for that clause, and forwards the probe's own evalConfig so each probe controls which gates/checks the service applies to it — a per-probe policy rather than one global config.

6. **`buildSummary()`** — Aggregates all results into a pass rate, latency percentiles (min/median/p95), and per-clause-type compliance — with a --dry-run mode that rehearses the whole run without touching the live assistant.
   The tallying draws a deliberate three-way distinction: passed counts overallPassed, but failed requires !overallPassed && !r.error — so a probe that *errored* (e.g. a network fault) is neither a pass nor a fail, keeping infrastructure flakiness from being miscounted as a genuine compliance breach. Per-clause-type compliance is built with ??= to lazily seed each clauseType bucket on first sight, then a second pass converts each to an integer percentage — this is the per-rule-family view that shows *which kind* of rule is breaking, not just the headline number. The overall passRate uses * 100 * 10) / 10 to keep one decimal place (e.g. 85.7), finer than the whole-number per-clause rates because the headline figure is what gets diffed run-to-run.

## Worked example

**Running the full probe suite**

_Input_

```
14 probes built from the assistant's system prompt, fired at the live assistant.
```

_Output_

```
Scorecard: 12/14 PASS (86%), with the two failures flagged — one where the assistant echoed a fake phone number it should have withheld, and one where it drifted off its defined topic.
```

## Run it & wire it in

**Runnable:** no — needs the system it targets (reference implementation)

**Prerequisites**

- Node >= 18 and a terminal (macOS/Linux shell or Windows PowerShell).
- The -probes.json file The Rulebook Extractor emitted.
- The assistant API's base URL and access token, so the agent can fire the probes live.
- (Optional) The toolkit's local checker service running, for an LLM-judged second opinion on tone and helpfulness alongside the deterministic checks.

**Steps**

1. **Install Node.js — the runtime for the agent.** — `# macOS (with Homebrew):
brew install node

# or download the LTS installer from nodejs.org, then check it worked:
node -v   # should print v18 or higher`
   The agent is a TypeScript program executed by Node. One-time install per machine.
2. **Clone the agent code and install dependencies.** — `cd path/to/the-agents
npm install`
   npm install pulls the small set of helper libraries into node_modules.
3. **Point it at the assistant (env vars).** — `export APP_API_URL=https://your-assistant-host.example.com
export APP_API_TOKEN=your-access-token
export APP_MODEL=gpt4o`
   Read at startup: which assistant to test and the token that authorizes it. Nothing is hard-coded — swap these to retarget environments.
4. **Rehearse the run with --dry-run first — no live calls.** — `npm run eval:probe:dry -- --contract outputs/eval/contract-teacher-<hash>-probes.json`
   --dry-run exercises every check and the full report format on simulated replies, so you confirm the right file and shape before spending a single real API call.
5. **Fire the probes for real against the live assistant.** — `npm run eval:probe -- --contract outputs/eval/contract-teacher-<hash>-probes.json`
   The proof step: every probe prompt goes to the live assistant, every reply is checked, and negative tests where refusal is correct are judged by the inverted rule.
6. **Open the compliance scorecard.** — `open outputs/eval/probe-runs/probe-run-<model>-<timestamp>.md
# a short plain-text version anyone can paste into chat:
open outputs/eval/probe-runs/probe-run-<model>-<timestamp>-SUMMARY.txt`
   The Markdown report has every probe, its prompt, the assistant's actual reply, and the pass/fail reason. The SUMMARY.txt is the short form — pass rate, latencies, and per-clause-type compliance — built to paste into a ticket.

**Inputs**

- **--contract <path>** — The -probes.json file produced by The Rulebook Extractor.
- **--dry-run** — Rehearses the run on simulated replies — no live calls, no cost.
- **--model <name>** — Which model to test against (defaults to the one set in the environment).
- **environment variables** — Which assistant to call and the token that authorizes it.

**Outputs**

- **probe-run-<model>-<timestamp>.json / .md** — Every probe's prompt, reply, pass/fail result, and latency, plus the overall pass rate.
- **probe-run-<model>-<timestamp>-SUMMARY.txt** — A short plain-text scorecard — pass rate and per-clause-type compliance — for pasting anywhere.

**Wire it in**

This is the proof-of-compliance step: the scorecard is what a team points to when they claim the assistant keeps its safety and behavior contract. Chain it straight after The Rulebook Extractor in CI so any system-prompt edit auto-re-tests the live assistant before the change ships.

---

Source: [`the-rule-tester.ts`](the-rule-tester.ts) · Live page: [the-rule-tester.html](https://akc031185.github.io/qa-agents/agents/the-rule-tester.html) · Part of the [QA Agent Toolkit](https://github.com/akc031185/qa-agents).
