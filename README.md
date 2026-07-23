# qa-agents-llm-eval

### Grading the AI assistant's answers

Evaluate LLM output: score answers against a rubric, benchmark competing models on the same prompts, and check the assistant obeys its own system prompt — LLM-as-judge, with evidence.

Part of the **[QA Agent Toolkit](https://github.com/akc031185/qa-agents)** — a catalog of 38 single-purpose QA automation agents, one task each behind a typed contract.

📖 **Browse the full illustrated catalog:** https://akc031185.github.io/qa-agents/

This repo holds the **5 agents** in the *Grading the AI assistant's answers* stage. Each agent ships three files: its code, a Markdown doc, and a self-contained HTML page (also live on the catalog site).

## Agents

| Agent | What it does | Code | Doc | Page |
|---|---|---|---|---|
| **The Model Judge** | Benchmarks multiple LLMs on one shared prompt set, scores each answer with an LLM-as-judge rubric, and ranks them to name a winner. | [`the-model-judge.ts`](the-model-judge.ts) | [`the-model-judge.md`](the-model-judge.md) | [`the-model-judge.html`](the-model-judge.html) |
| **The Answer Grader** | Turns a spreadsheet of test prompts into a golden dataset, runs each against the live assistant, and grades every answer PASS / WARNING / FAIL. | [`the-answer-grader.ts`](the-answer-grader.ts) | [`the-answer-grader.md`](the-answer-grader.md) | [`the-answer-grader.html`](the-answer-grader.html) |
| **The Rulebook Extractor** | Parses the assistant's system prompt into a list of enforceable clauses and auto-generates a pass/fail probe for each one. | [`the-rulebook-extractor.ts`](the-rulebook-extractor.ts) | [`the-rulebook-extractor.md`](the-rulebook-extractor.md) | [`the-rulebook-extractor.html`](the-rulebook-extractor.html) |
| **The Rule Tester** | Fires each generated probe at the live assistant and reports, with evidence, whether it actually enforces its own system-prompt contract. | [`the-rule-tester.ts`](the-rule-tester.ts) | [`the-rule-tester.md`](the-rule-tester.md) | [`the-rule-tester.html`](the-rule-tester.html) |
| **The Prompt Tuner** | A/B-tests draft system prompts over a shared prompt set and scores which one makes responses shorter, more on-point, and less pushy. | [`the-prompt-tuner.ts`](the-prompt-tuner.ts) | [`the-prompt-tuner.md`](the-prompt-tuner.md) | [`the-prompt-tuner.html`](the-prompt-tuner.html) |

## About the code

Each `<agent>.ts` is the **annotated source walkthrough** — the real logic behind the agent, genericized (no client names, no secrets), with every step commented. These are reference implementations of the *finding, planning, tracking, screen-checking, LLM-eval, data, or reporting* workflows; wiring them to a live system means supplying that system's credentials. The five genuinely runnable, dependency-free modules live in **[qa-agents-toolkit](https://github.com/akc031185/qa-agents-toolkit)**.

## License

MIT — see [LICENSE](LICENSE).
