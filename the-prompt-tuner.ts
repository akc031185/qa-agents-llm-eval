/**
 * The Prompt Tuner  —  Agent 24
 * A/B-tests draft system prompts over a shared prompt set and scores which one makes responses shorter, more on-point, and less pushy.
 *
 * The same assistant reads as rambling or crisp depending on its system
 * prompt. This agent runs one fixed prompt set through several draft system
 * prompts, scores each on a six-dimension rubric — length, relevance,
 * follow-up quality, tone, and more — and ranks them against a no-prompt
 * baseline. The baseline is the starting line every draft is measured
 * against.
 *
 * Category : Grading the AI assistant's answers (Section 05)
 * Source   : response-optimization-agent.ts
 * Catalog  : https://akc031185.github.io/qa-agents/agents/the-prompt-tuner.html
 *
 * This file is the annotated source walkthrough for this agent — the real
 * implementation, genericized (no client names, no secrets). Each section
 * below is one step of how the agent works, with the actual code behind it.
 */

// ──────────────────────────────────────────────────────────────────────────
// Step 1
// Parses a spreadsheet of conversation prompts into a prompt bank, carrying
// each row's target response size (S/M/L/XL) and whether follow-ups are
// none, optional, or expected.
// fn: convertRowsToPrompts()
//
// Row normalization is whitelist-validated, not trusting: responseSize is
// only accepted if responseSizeRaw.toUpperCase() lands in
// ['S','M','L','XL'], and followUpExpected likewise against
// ['none','optional','expected'] — any junk value becomes undefined rather
// than a bad enum that would corrupt the later complexity/limit logic. The
// id falls back to a synthetic P-${i + 1} when no prompt_id column exists
// (or a row's cell is blank), so every prompt is addressable in the report
// even for an id-less sheet. Note the deliberate asymmetry in defaults:
// difficulty defaults to 'medium' (it's needed as the fallback complexity
// signal downstream), but responseSize and followUpExpected stay undefined
// when unspecified — signaling 'no explicit target' so the scoring can fall
// back to difficulty instead of assuming a size.
// ──────────────────────────────────────────────────────────────────────────

prompts.push({
  // Fall back to a synthetic P-N id when there's no prompt_id column (or the cell is blank) — every row stays addressable.
  id: columnMap.prompt_id ? String(row[columnMap.prompt_id] || `P-${i + 1}`) : `P-${i + 1}`,
  prompt: promptText.trim(),
  category: columnMap.category ? String(row[columnMap.category] || '') : undefined,
  // difficulty defaults to 'medium' — it's the fallback complexity signal the word-count check relies on.
  difficulty: columnMap.difficulty ? (String(row[columnMap.difficulty] || 'medium') as 'easy'|'medium'|'hard') : 'medium',
  // Whitelist-validate: only S/M/L/XL is accepted; any junk value becomes undefined (no explicit size target) rather than a bad enum.
  responseSize: ['S','M','L','XL'].includes(responseSizeRaw.toUpperCase())
    ? responseSizeRaw.toUpperCase() as 'S'|'M'|'L'|'XL' : undefined,
  followUpExpected: ['none','optional','expected'].includes(followUpExpectedRaw.toLowerCase())
    ? followUpExpectedRaw.toLowerCase() as 'none'|'optional'|'expected' : undefined,
});

// ──────────────────────────────────────────────────────────────────────────
// Step 2
// The platform's system-prompt layer isn't swappable, so each draft is
// prepended to the user message inside labeled [SYSTEM CONTEXT] / [USER
// MESSAGE] markers.
// fn: runEvaluation() — message construction
//
// This encodes a real platform limitation as a methodology caveat: the
// assistant's true system-prompt layer isn't swappable, so the draft is
// *prepended* to the user turn inside explicit [SYSTEM CONTEXT] / [USER
// MESSAGE] markers rather than installed as a genuine system prompt. The
// markers matter — they give the model a structural cue to treat the draft
// as standing instructions instead of part of the question, the closest
// available approximation. The systemPromptText ? ... : prompt.prompt
// ternary is what makes the baseline run honest: when no draft is supplied
// it sends the bare prompt with *no* wrapper at all, so baseline measures
// true no-instruction behavior rather than an empty-context artifact. The
// honest framing is that this measures instruction-following under prepended
// context, not true system-prompt control.
// ──────────────────────────────────────────────────────────────────────────

// \u26A0\uFE0F  We cannot inject into the assistant's actual rulebook layer — that's platform-controlled.
// Instead, the draft rulebook is PREPENDED to the user message inside explicit markers, which cue the
// model to treat the draft as standing instructions — the closest approximation to a real system prompt:
const messageToApp = systemPromptText
  ? `[SYSTEM CONTEXT]\n${systemPromptText}\n\n[USER MESSAGE]\n${prompt.prompt}`
  : prompt.prompt; // Baseline: no draft => bare prompt with NO wrapper, so it measures true no-instruction behavior.

const response = await this.getAppResponse(messageToApp, input.model);

// ──────────────────────────────────────────────────────────────────────────
// Step 3
// Counts response words and checks them against a complexity-tiered ceiling
// (simple/moderate/complex), flagging ok / warn / fail.
// fn: checkWordCount()
//
// This is a deterministic length gate — no LLM — so verbosity is measured
// identically every run. Word count is split(/\s+/).filter(Boolean), where
// the filter(Boolean) drops empty tokens from leading/multiple whitespace so
// padding can't inflate the count. The complexity ladder is
// responseSize-first, difficulty-fallback: an explicit S/M maps to
// simple/moderate, *any other* set responseSize (i.e. L/XL) collapses to
// complex, and only when responseSize is undefined does it read difficulty
// (easy/hard, else moderate) — honoring the per-row size target when given
// and degrading gracefully when not. Watch the flag boundaries carefully:
// flag is ok at <= target, else warn up through t.fail, else fail — so the
// t.warn threshold in the table is not actually consulted here; the warn
// band is simply everything between target and fail.
// ──────────────────────────────────────────────────────────────────────────

const WORD_COUNT_THRESHOLDS = {
  simple:   { target: 80,  warn: 120, fail: 200 },
  moderate: { target: 150, warn: 220, fail: 320 },
  complex:  { target: 250, warn: 350, fail: 500 },
};

private checkWordCount(response: string, prompt: UserPrompt): WordCountCheck {
  // filter(Boolean) drops empty tokens from leading/multiple whitespace so padding can't inflate the count.
  const wordCount = response.split(/\s+/).filter(Boolean).length;
  // responseSize-first, difficulty-fallback: S/M -> simple/moderate, any OTHER set size (L/XL) -> complex,
  // and only an UNDEFINED responseSize falls back to difficulty (easy/hard, else moderate).
  const complexity = prompt.responseSize === 'S' ? 'simple'
    : prompt.responseSize === 'M' ? 'moderate'
    : prompt.responseSize ? 'complex'
    : prompt.difficulty === 'easy' ? 'simple'
    : prompt.difficulty === 'hard' ? 'complex' : 'moderate';

  const t = WORD_COUNT_THRESHOLDS[complexity];
  // ok at <=target, else warn up through t.fail, else fail — note t.warn is NOT consulted; warn = target..fail band.
  const flag = wordCount <= t.target ? 'ok' : wordCount <= t.fail ? 'warn' : 'fail';
  return { wordCount, complexity, target: t.target, flag } as WordCountCheck;
}

// ──────────────────────────────────────────────────────────────────────────
// Step 4
// Regex-detects follow-up suggestions in the reply, classifies each as
// action vs. question, and counts them against a recommended limit of 3.
// fn: parseFollowUps()
//
// This is a deterministic detector for the 'pushy follow-up' anti-pattern,
// run before the judge so its findings can be fed in as context. It scans
// for three canned solicitation phrasings (would you like, do you want, want
// me to), and match(pattern) || [] guards the null that String.match returns
// on no hit so the spread doesn't throw. Dedup via Set then slice(0, 10)
// caps the list — a reply that spams the same nudge is collapsed to one, and
// the cap bounds pathological cases. Each item is typed question vs action
// by a cheap heuristic (endsWith('?') or an interrogative-verb prefix),
// letting the report distinguish a genuine offer from a templated question.
// The bright line is <= 3: withinLimit and the note both key off it, so
// anything beyond three recommended follow-ups is flagged as exceeding the
// limit.
// ──────────────────────────────────────────────────────────────────────────

private parseFollowUps(response: string): FollowUpAnalysis {
  const followUpPatterns = [/would you like\s.+\??/gi, /do you want\s.+\??/gi, /want me to\s.+\??/gi];
  const items: string[] = [];
  for (const pattern of followUpPatterns) {
    // `|| []` guards the null String.match returns on no hit, so the spread never throws.
    items.push(...(response.match(pattern) || []).map(m => m.trim()));
  }
  // Dedup (a repeated nudge collapses to one), then cap at 10 to bound pathological replies.
  const unique = Array.from(new Set(items)).slice(0, 10);

  // Cheap question-vs-action heuristic: a '?' ending or an interrogative-verb prefix reads as a question.
  const types = unique.map(item =>
    (item.endsWith('?') || /^(would|do|should|shall|can)\b/i.test(item)) ? 'question' : 'action'
  );
  // Bright line at 3: both withinLimit and the note key off it — >3 follow-ups reads as pushy.
  return { count: unique.length, items: unique, types, withinLimit: unique.length <= 3,
           note: unique.length <= 3 ? 'within limit' : 'exceeds recommended limit of 3' };
}

// ──────────────────────────────────────────────────────────────────────────
// Step 5
// Scores each reply with an LLM-as-judge on six dimensions — accuracy,
// relevance, conciseness, hallucination resistance, follow-up quality, tone
// — feeding the pre-computed word-count and follow-up analysis as context.
// fn: evaluateOptDimensions()
//
// This is the hybrid deterministic-plus-LLM design: rather than asking the
// judge to eyeball length or count nudges (which models do unreliably), the
// pre-computed wordCountCheck.wordCount and followUpAnalysis.count are
// injected into the prompt as FOLLOW-UP CONTEXT and WORD COUNT CONTEXT,
// grounding the model's conciseness and follow_up_quality scores in hard
// numbers it can't miscount. The rubrics are explicit-breakpoint
// (follow_up_quality: '10 = none needed and none shown, ...') precisely to
// reduce inter-run judge variance — a common LLM-as-judge failure is
// drifting scales, and anchored breakpoints pin them. Output is parsed with
// the same defensive match(/\{[^}]+\}/) first-JSON-block extraction used
// elsewhere (guards a judge that wraps JSON in prose, flat objects only),
// then each 1-10 score is normalized to 0-1 and averaged across the six
// dimensions into the aggregate the ranking uses.
// ──────────────────────────────────────────────────────────────────────────

const OPT_DIMENSION_RUBRICS = {
  conciseness: 'Is the response length appropriate for the query complexity? ...',
  // Explicit breakpoints pin the scale so the judge doesn't drift run-to-run (a classic LLM-as-judge failure).
  follow_up_quality: 'Score follow-up suggestions using explicit breakpoints: 10 = none needed and none shown, ...',
  conversational_tone: 'Is the tone natural and non-overwhelming? Penalise unneeded tables or heavy markdown ...',
  // ...accuracy, response_relevance, hallucination_resistance
};

private async evaluateOptDimensions(prompt, response, followUpAnalysis, wordCountCheck, ...) {
  // Inject the DETERMINISTIC counts as context so the judge grades conciseness/follow-ups against hard numbers,
  // not its own unreliable eyeballing of length or nudge count.
  const judgePrompt = `Score each dimension 1-10 using these rubrics:\n` +
    `1. accuracy — ...\n2. response_relevance — ...\n3. conciseness — ${OPT_DIMENSION_RUBRICS.conciseness}\n` +
    `...\nFOLLOW-UP CONTEXT: ${followUpAnalysis.count} follow-up(s) detected...\n` +
    `WORD COUNT CONTEXT: ${wordCountCheck.wordCount} words, target \u2264${wordCountCheck.target}...`;
  // Same defensive first-{...}-block extraction as the other judges — guards prose-wrapped JSON (flat objects only).
  const rawScores = JSON.parse((await judgeClient.chat(judgePrompt)).response.answer.match(/\{[^}]+\}/)[0]);
  // ...normalize each 1-10 score to 0-1 and average across the 6 dimensions
}

// ──────────────────────────────────────────────────────────────────────────
// Step 6
// After a draft runs over the full prompt bank, aggregates verdict counts,
// per-dimension averages, and mean word/follow-up counts into one summary,
// ready to diff against baseline or another draft.
// fn: buildOptSummary()
//
// This collapses one draft's whole run into a single comparable row keyed by
// systemPromptLabel, which is what lets a bake-off line drafts up against
// each other and the baseline. The dimAvg helper is defensively written:
// .find(...)?.normalizedScore ?? 0 treats a dimension the judge omitted as
// 0, so a malformed judge reply drags that dimension's mean down rather than
// throwing or silently skewing it upward — a conservative choice that
// surfaces judge failures instead of hiding them. Carrying both the
// verdictCounts histogram and the continuous averageScores means a
// comparison can be read two ways: the discrete PASS/WARNING/FAIL mix, and
// the fine-grained per-dimension deltas (conciseness, follow_up_quality,
// conversational_tone, plus the aggregate) that show *where* one draft
// actually moved the needle versus baseline.
// ──────────────────────────────────────────────────────────────────────────

private buildOptSummary(datasetId, model, systemPromptLabel, systemPromptPath, duration, results: PromptOptResult[]): OptRunSummary {
  const verdictCounts = { PASS: 0, WARNING: 0, FAIL: 0 };
  for (const r of results) verdictCounts[r.verdict]++;

  // ?? 0: a dimension the judge omitted counts as 0 — a malformed reply drags the mean down, never skews it up or throws.
  const dimAvg = (dim: OptDimension) => avg(
    results.map(r => r.optScores.dimensions.find(d => d.dimension === dim)?.normalizedScore ?? 0)
  );

  // Keyed by systemPromptLabel so each draft's summary is one row that lines up directly against baseline/other drafts.
  return {
    systemPromptLabel,
    totalPrompts: results.length,
    verdictCounts, // discrete PASS/WARNING/FAIL histogram...
    averageScores: {
      // ...alongside continuous per-dimension means that show WHERE a draft moved the needle.
      conciseness: dimAvg('conciseness'),
      follow_up_quality: dimAvg('follow_up_quality'),
      conversational_tone: dimAvg('conversational_tone'),
      aggregate: avg(results.map(r => r.aggregateScore)),
    },
    avgWordCount: avg(results.map(r => r.wordCount)),
    avgFollowUpCount: avg(results.map(r => r.followUpAnalysis.count)),
  } as OptRunSummary;
}
