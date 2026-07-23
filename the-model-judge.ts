/**
 * The Model Judge  —  Agent 20
 * Benchmarks multiple LLMs on one shared prompt set, scores each answer with an LLM-as-judge rubric, and ranks them to name a winner.
 *
 * Any assistant can be backed by several candidate models, and they don't
 * score equally. This agent runs one fixed prompt set through each model,
 * scores every response on a shared rubric, and lays the results side by
 * side so the model choice rests on evidence, not preference.
 *
 * Category : Grading the AI assistant's answers (Section 05)
 * Source   : model-comparison-agent.ts
 * Catalog  : https://akc031185.github.io/qa-agents/agents/the-model-judge.html
 *
 * This file is the annotated source walkthrough for this agent — the real
 * implementation, genericized (no client names, no secrets). Each section
 * below is one step of how the agent works, with the actual code behind it.
 */

// ──────────────────────────────────────────────────────────────────────────
// Step 1
// Resolves the model set to benchmark: named in-house models from
// APP_MODELS, a default pair when none are named, plus enabled
// EXTERNAL_MODELS (Gemini, Claude) when --include-external is set. Throws
// below two.
// fn: resolveModels()
//
// Resolution is precedence-ordered: an explicitly requested id is looked up
// in APP_MODELS first and only falls through to EXTERNAL_MODELS if it isn't
// an in-house model — and an external match is dropped unless
// external.enabled, so a disabled provider never enters the run. With no
// input.models it defaults to the gpt4o/gpt4omini pair; --include-external
// then appends every external that is enabled, not onDemand, and not already
// present (the dedupe guard stops a requested id being added twice). The
// real guard is models.length < 2: a comparison needs at least two
// contestants, so a typo'd single id or an all-disabled external set fails
// fast instead of producing a meaningless one-model ranking.
// ──────────────────────────────────────────────────────────────────────────

private resolveModels(input: ComparisonInput): ModelDef[] {
  let models: ModelDef[] = [];

  if (input.models && input.models.length > 0) {
    for (const modelId of input.models) {
      // In-house registry is checked FIRST — a requested id is only treated as external if it isn't an app model.
      const inHouse = APP_MODELS.find(m => m.id === modelId);
      if (inHouse) { models.push(inHouse); continue; }
      // Fall-through: accept an external id only if that provider is enabled; a disabled one is silently skipped.
      const external = EXTERNAL_MODELS.find(m => m.id === modelId);
      if (external && external.enabled) { models.push(external); continue; }
    }
  } else {
    // Default: the two standard in-house brains
    models = APP_MODELS.filter(m => ['gpt4o', 'gpt4omini'].includes(m.id));
  }

  if (input.includeExternal) {
    for (const ext of EXTERNAL_MODELS) {
      // Append benchmarks: enabled, not on-demand (pay-per-call), and not already present (dedupe guard).
      if (ext.enabled && !ext.onDemand && !models.find(m => m.id === ext.id)) {
        models.push(ext);
      }
    }
  }
  // Real guard: a comparison needs at least 2 contestants, so a typo'd id or all-disabled set fails fast.
  if (models.length < 2) {
    throw new Error('Need at least 2 models for comparison.');
  }
  return models;
}

// ──────────────────────────────────────────────────────────────────────────
// Step 2
// Sends the identical prompt to each model and captures the response text
// plus latency, before any scoring runs.
// fn: evaluatePromptWithModel()
//
// Provider-routed dispatch: provider === 'app' goes through the in-house
// chat client with a generous timeout: 180000 (3 min) — a cold model
// shouldn't false-fail on latency alone, since a premature timeout would
// register as a failed answer rather than a slow one. The key design choice
// is that latency is captured as a first-class result (responseTimeMs) right
// beside the answer text and before any scoring runs, so a model that scores
// well but answers slowly stays visible in the ranking. The gemini and
// claude branches hit their own direct-API helpers that return the same
// {answer, timeMs} shape, keeping downstream scoring provider-agnostic; only
// these three providers ever arrive here because resolveModels already
// filtered the set.
// ──────────────────────────────────────────────────────────────────────────

private async evaluatePromptWithModel(
  promptId: string, prompt: string, model: ModelDef
): Promise<PromptModelResult> {
  let response: string;
  let responseTimeMs: number;

  if (model.provider === 'app') {
    // In-house client — 180s timeout: a cold model shouldn't false-fail on latency alone.
    const client = createAppClient({ model: model.id, timeout: 180000 });
    const chatResult = await client.chat(prompt);
    response = chatResult.response.answer;
    // messageResponseTime is the model's real latency, captured as a first-class metric beside the answer.
    responseTimeMs = chatResult.telemetry.messageResponseTime;
  } else if (model.provider === 'gemini') {
    // External providers: direct API helpers return the same {answer, timeMs} shape so scoring stays provider-agnostic.
    const result = await this.callGeminiDirect(prompt);
    response = result.answer; responseTimeMs = result.timeMs;
  } else if (model.provider === 'claude') {
    const result = await this.callClaudeDirect(prompt);
    response = result.answer; responseTimeMs = result.timeMs;
  }
  // ... scoring happens next (see evaluateRubricDimensions)
  return { promptId, model: model.id, response, responseTimeMs /* , ... */ } as PromptModelResult;
}

// ──────────────────────────────────────────────────────────────────────────
// Step 3
// Scores each response with an LLM-as-judge (gpt4omini) on six rubric
// dimensions, 1-10 each, returned as strict JSON.
// fn: evaluateRubricDimensions()
//
// This is the LLM-as-judge core: gpt4omini scores the answer 1-10 on six
// dimensions, and the prompt hard-requires JSON-only output so the reply can
// be parsed. judgeAnswer.match(/\{[^}]+\}/) extracts the first {...} block —
// a defensive guard against a judge that wraps its JSON in prose despite the
// instruction (a common LLM quirk), safe only because the flat rubric object
// has no nested braces for the non-greedy [^}]+ to trip on. Each raw score
// is clamped to 1-10 with || 5 filling any missing dimension with a neutral
// value, so a partial judge reply degrades rather than crashes; scores
// normalize to 0-1 and each is gated at >= 0.70 — meaning passed is
// per-dimension, while averageNormalized is the single aggregate the ranking
// ultimately sorts on.
// ──────────────────────────────────────────────────────────────────────────

private async evaluateRubricDimensions(prompt: string, response: string) {
  // JSON-mode by instruction: the judge is told to respond with ONLY a JSON object so the reply is parseable.
  const judgePrompt = `You are an evaluation judge. Score the following AI
response on these 6 dimensions using a scale of 1-10.

USER PROMPT: ${prompt}
AI RESPONSE: ${response}

1. accuracy  2. completeness  3. clarity_structure
4. handling_ambiguity  5. hallucination_resistance  6. formatting_fidelity

Respond ONLY with a JSON object, no other text.`;

  // A cheap, fixed judge model (gpt4omini) scores every answer — the SAME judge keeps scores comparable across models.
  const judgeClient = createAppClient({ model: 'gpt4omini' });
  const judgeAnswer = (await judgeClient.chat(judgePrompt)).response.answer;
  // Extract the first {...} block — defends against a judge that wraps its JSON in prose (flat object only, no nesting).
  const rawScores = JSON.parse(judgeAnswer.match(/\{[^}]+\}/)[0]);

  const dimensionScores = dimensions.map(dim => {
    // Clamp to 1-10 and default any missing dimension to 5 (neutral) — a partial judge reply degrades, never crashes.
    const rawScore = Math.min(10, Math.max(1, rawScores[dim] || 5));
    const normalizedScore = Math.round((rawScore / 10) * 1000) / 1000;
    // Per-dimension PASS gate at 0.70; averageNormalized (below) is the aggregate the ranking actually sorts on.
    return { dimension: dim, rawScore, normalizedScore, passed: normalizedScore >= 0.70 };
  });
  const averageNormalized = /* mean of the 6 normalizedScore values */ 0;
  return { dimensions: dimensionScores, averageNormalized };
}

// ──────────────────────────────────────────────────────────────────────────
// Step 4
// After the full matrix runs, aggregates per model: mean aggregate score,
// PASS count, pass rate, and mean latency.
// fn: buildModelSummaries()
//
// Per-model roll-up over the full matrix, where the !r.error filter is
// load-bearing: errored responses are excluded from every average, so a
// model that timed out on three prompts isn't dragged down by counting those
// as zeros — they simply don't count toward total. passCount tallies the
// verdict === 'PASS' field (not the raw score), and both avgAggregate and
// avgResponseTimeMs are guarded by total > 0 to dodge a divide-by-zero when
// every prompt for a model errored. passRate is rendered as a rounded
// percentage string ('82%') purely for display, while avgAggregate stays a
// 3-decimal number — the ranking sorts on the number, never the string.
// ──────────────────────────────────────────────────────────────────────────

private buildModelSummaries(models: ModelDef[], results: PromptModelResult[]): ModelSummary[] {
  return models.map(model => {
    // !r.error is load-bearing: errored responses are dropped from every average, not counted as zeros.
    const modelResults = results.filter(r => r.model === model.id && !r.error);
    const passCount = modelResults.filter(r => r.verdict === 'PASS').length;
    const total = modelResults.length;

    // total>0 guards divide-by-zero when every prompt for this model errored out.
    const avgAggregate = total > 0
      ? Math.round((modelResults.reduce((s, r) => s + r.aggregateScore, 0) / total) * 1000) / 1000
      : 0;
    const avgResponseTimeMs = total > 0
      ? Math.round(modelResults.reduce((s, r) => s + r.responseTimeMs, 0) / total)
      : 0;

    // passRate is a display string (e.g. "82%"); the ranking sorts on avgAggregate (a number), not this.
    return { model: model.id, provider: model.provider, totalPrompts: total,
             passCount, avgAggregate, avgResponseTimeMs,
             passRate: total > 0 ? `${Math.round((passCount / total) * 100)}%` : '0%' };
  });
}

// ──────────────────────────────────────────────────────────────────────────
// Step 5
// Ranks models by mean aggregate, names a winner, and writes a
// recommendation calibrated by the top-to-bottom score gap (< 0.05 is a tie,
// decide on latency and cost).
// fn: buildRecommendation()
//
// The recommendation is calibrated by the score gap, not the raw winner:
// sorted arrives ranked by avgAggregate descending, so sorted[0] is best and
// sorted[sorted.length - 1] worst, and the gap between them is bucketed — <
// 0.05 means effectively tied, flipping the advice to 'choose on latency and
// cost'; < 0.15 is a moderate trade-off; anything larger is a clear win
// worth acting on. These thresholds exist because a rubric-scored aggregate
// carries noise, so a 0.02 lead is not a real difference. It then re-sorts a
// copy ([...sorted]) by avgResponseTimeMs and, if the fastest model isn't
// the winner, appends that fact — deliberately surfacing the
// quality-vs-speed tension rather than hiding it behind the top score.
// ──────────────────────────────────────────────────────────────────────────

private buildRecommendation(sorted: ModelSummary[]): string {
  // sorted is already ranked by avgAggregate desc: [0] is the best model, the last entry is the worst.
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];

  let rec = `Winner: ${best.model} (${best.provider}) with aggregate score ` +
    `${best.avgAggregate.toFixed(3)} and ${best.passRate} pass rate.`;

  if (sorted.length > 1) {
    // Bucket the top-to-bottom gap: a rubric aggregate is noisy, so a tiny lead isn't a real difference.
    const gap = best.avgAggregate - worst.avgAggregate;
    if (gap < 0.05) rec += ' Models perform similarly — choose based on latency and cost.';
    else if (gap < 0.15) rec += ' Moderate performance difference — consider the trade-off.';
    else rec += ' Significant performance gap — strongly recommend the top model.';
  }

  // Re-sort a COPY by latency; if the fastest model isn't the winner, surface the quality-vs-speed trade-off.
  const fastest = [...sorted].sort((a, b) => a.avgResponseTimeMs - b.avgResponseTimeMs)[0];
  if (fastest.model !== best.model) rec += ` Fastest: ${fastest.model} (${fastest.avgResponseTimeMs}ms avg).`;
  return rec;
}
