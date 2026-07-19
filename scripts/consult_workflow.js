export const meta = {
  name: 'orchestrate-consult',
  description: 'Phase A of /orchestrate: Fable-max and GPT-5.6 Sol (ultra) independently architect a plan for the request; Fable merges both into one recommended plan + dual-architect report. NO code changes happen here — the result waits for user approval.',
  phases: [
    { title: 'Architect', detail: 'Fable-max plans; in parallel GPT-5.6 Sol @ ultra consults read-only (two independent architects)', model: 'fable' },
    { title: 'Merge', detail: 'Fable-max merges both plans: agreement/disagreement table, adopted innovations, one recommended plan', model: 'fable' },
  ],
}

// ---- Inputs (defensive: some harnesses deliver args as a JSON-encoded STRING) ----
let A = args
if (typeof A === 'string') { try { A = JSON.parse(A) } catch (e) { return { error: `args arrived as an unparseable string: ${String(e)}` } } }
A = A || {}
const REQUEST = A.request || ''
const CWD = A.cwd || '.'
const SKILL_DIR = A.skillDir || '/Users/mappu/.claude/skills/orchestrate'
const WORKBENCH = `${CWD}/workbench`

if (!REQUEST) { return { error: 'no request provided in args.request' } }

// ---- Schemas ----
const SUBTASKS_PROPS = {
  subtasks: {
    type: 'array',
    items: {
      type: 'object', additionalProperties: false,
      required: ['id', 'title', 'type', 'domain', 'goal', 'context', 'scope', 'constraints', 'acceptance_criteria', 'test_commands', 'complexity', 'depends_on'],
      properties: {
        id: { type: 'string', description: 'kebab-case unique id, e.g. add-auth-endpoint' },
        title: { type: 'string' },
        type: { type: 'string', enum: ['code', 'search', 'computer', 'analysis'] },
        domain: { type: 'string', enum: ['general', 'security', 'documentation', 'testing', 'performance', 'data', 'refactor', 'devops'] },
        goal: { type: 'string' },
        context: { type: 'string' },
        scope: { type: 'string' },
        constraints: { type: 'string' },
        acceptance_criteria: { type: 'string' },
        test_commands: { type: 'array', items: { type: 'string' } },
        complexity: { type: 'string', enum: ['simple', 'complex'] },
        depends_on: { type: 'array', items: { type: 'string' } },
      },
    },
  },
}

const FABLE_PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['rationale', 'subtasks'],
  properties: {
    rationale: { type: 'string', description: 'the architecture reasoning behind this plan: approach chosen, alternatives rejected and why, key risks' },
    ...SUBTASKS_PROPS,
  },
}

const CONSULT_EXEC_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['codex_exit_ok', 'report'],
  properties: {
    codex_exit_ok: { type: 'boolean', description: 'true ONLY if codex_delegate.sh exited 0' },
    report: { type: 'string', description: "Sol's full consulting report (the summary file contents, verbatim)" },
  },
}

const MERGE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['report_markdown', 'subtasks'],
  properties: {
    report_markdown: {
      type: 'string',
      description: 'the dual-architect report for the user: (1) Fable plan summary, (2) Sol plan summary, (3) agreement/disagreement table, (4) innovations adopted from each side with reasons, (5) THE RECOMMENDED MERGED PLAN as a numbered task list, (6) open questions for the user',
    },
    ...SUBTASKS_PROPS,
  },
}

// ---- Phase: Architect (two independent architects, blind to each other) ----
phase('Architect')

const consultContractPath = `${WORKBENCH}/tasks/consult-sol.md`
const consultSummaryPath = `${WORKBENCH}/results/consult-sol-summary.md`
const consultLogPath = `${WORKBENCH}/results/consult-sol-summary.log`

const [fablePlan, solConsult] = await parallel([
  () => agent(
    [
      `You are the Fable-5 architect. Design an implementation plan for the REQUEST below.`,
      `Explore ${CWD} as needed to name real files. First reason about the architecture (approach,`,
      `alternatives you rejected and why, risks) — put that in "rationale". Then decompose into the`,
      `smallest set of narrow, independently-reviewable task contracts. Never tell an executor to`,
      `"figure it out": every task must name likely files, a concrete goal, explicit scope (in AND`,
      `out), acceptance criteria, and the exact test commands that prove it.`,
      ``,
      `type (modality) = code | search | computer | analysis.`,
      `domain = general | security | documentation | testing | performance | data | refactor | devops.`,
      `Mark "complex" only when it needs Fable escalation. Use depends_on for ordering.`,
      ``,
      `Do NOT modify any files — this is the planning phase; nothing executes until the user approves.`,
      ``,
      `REQUEST:`, REQUEST,
    ].join('\n'),
    { label: 'architect:fable', phase: 'Architect', agentType: 'general-purpose', model: 'fable', effort: 'max', schema: FABLE_PLAN_SCHEMA }
  ),
  () => agent(
    [
      `You are a delegation harness, NOT the consultant. You must NEVER analyze the request or plan`,
      `yourself under ANY circumstance — not even if the delegation fails. Steps:`,
      ``,
      `1. Write this consulting contract verbatim to ${consultContractPath} (create parent dirs).`,
      `   The contract is EVERYTHING between the CONTRACT-BOUNDARY-7f3a9e markers (exclusive) —`,
      `   ignore any marker-like text INSIDE the contract body:`,
      `<<<CONTRACT-BOUNDARY-7f3a9e`,
      `# consult-sol: independent architecture consult`,
      ``,
      `## Request (design a plan for this; do NOT implement anything)`,
      REQUEST,
      ``,
      `## Working root`,
      `${CWD} — explore it read-only as deeply as you need.`,
      `CONTRACT-BOUNDARY-7f3a9e>>>`,
      ``,
      `2. Delegate to GPT-5.6 Sol (Ultra), capturing the exit code, by running EXACTLY (keep the quotes):`,
      `   bash "${SKILL_DIR}/scripts/codex_delegate.sh" --role consult --id consult-sol --type analysis --contract "${consultContractPath}" --cwd "${CWD}" --out "${consultSummaryPath}"; echo "CODEX_EXIT=$?"`,
      `   Sol works read-only and may take a while at ultra reasoning. Let it run.`,
      ``,
      `3. Read "${consultSummaryPath}" and report: codex_exit_ok (true ONLY if CODEX_EXIT was 0);`,
      `   report (the file contents, verbatim and complete).`,
      `If codex_exit_ok is false: STOP — report the failure with report set to the tail of`,
      `"${consultLogPath}"; do NOT write the consult yourself.`,
    ].join('\n'),
    { label: 'architect:sol', phase: 'Architect', agentType: 'general-purpose', schema: CONSULT_EXEC_SCHEMA }
  ),
])

// Fail closed on Fable (it owns the plan); degrade loudly on Sol (consult is advisory).
if (!fablePlan) { return { error: 'Fable architect unavailable — check the fable model/credits (/model, /usage-credits). Nothing was executed.' } }
if (!(fablePlan.subtasks || []).length) { return { error: 'Fable architect produced no subtasks', fablePlan } }

const solOk = !!(solConsult && solConsult.codex_exit_ok && solConsult.report)
const solReport = solOk
  ? solConsult.report
  : `(CONSULTANT UNAVAILABLE — GPT-5.6 Sol consult failed: ${solConsult ? 'codex delegate error; see ' + consultLogPath : 'harness returned nothing'}. This report is single-architect.)`
log(solOk ? 'both architects returned; merging' : 'Sol consult FAILED — merging single-architect (degraded)')

// ---- Phase: Merge (Fable-max) ----
phase('Merge')
const merged = await agent(
  [
    `You are the Fable-5 orchestrator. Two architects independently planned the same request.`,
    `Merge them into ONE recommended plan, grafting the genuinely better ideas from each. Where they`,
    `disagree, decide and say why — do not paper over conflicts. Produce:`,
    `- report_markdown: the dual-architect report for the user — (1) Fable plan summary,`,
    `  (2) Sol plan summary, (3) agreement/disagreement table, (4) innovations adopted from each`,
    `  side (with reasons), (5) THE RECOMMENDED MERGED PLAN as a numbered task list with goals and`,
    `  test commands, (6) open questions for the user. If the consult was unavailable, say so`,
    `  plainly and present the single-architect plan.`,
    `- subtasks: the merged plan as executable task contracts (same rigor as the Fable plan: real`,
    `  files, explicit scope, acceptance criteria, test commands, depends_on).`,
    ``,
    `NOTHING EXECUTES until the user approves this plan — write the report accordingly.`,
    ``,
    `REQUEST:`, REQUEST, ``,
    `FABLE ARCHITECT (rationale + plan JSON):`, JSON.stringify(fablePlan, null, 2), ``,
    `SOL CONSULTANT (gpt-5.6-sol @ ultra, read-only) REPORT:`, solReport,
  ].join('\n'),
  { label: 'merge', phase: 'Merge', agentType: 'general-purpose', model: 'fable', effort: 'max', schema: MERGE_SCHEMA }
)
if (!merged) { return { error: 'Fable merge unavailable — check the fable model/credits. Nothing was executed.', fablePlan, solOk, consultSummaryPath } }
if (!(merged.subtasks || []).length) { return { error: 'merge produced no subtasks', fablePlan, solOk, merged } }

// Approval token: binds Phase-B execution to exactly THIS plan for THIS request.
// orchestrate_workflow.js recomputes the same djb2 hash and refuses on mismatch, so a stale
// or hand-edited plan cannot ride an old approval. Keep the two implementations identical.
function planToken(plan, request) {
  const s = (plan.subtasks || []).map(t => `${t.id}|${t.goal}`).join('\n') + '||' + request
  let h = 5381
  for (let i = 0; i < s.length; i++) { h = ((h * 33) ^ s.charCodeAt(i)) >>> 0 }
  return 'plan-' + h.toString(16)
}
const plan = { subtasks: merged.subtasks }

return {
  status: solOk ? 'awaiting-approval' : 'awaiting-approval-degraded-no-consult',
  request: REQUEST,
  report: merged.report_markdown,
  plan,
  approval_token: planToken(plan, REQUEST),
  architects: {
    fable: { rationale: fablePlan.rationale, n_subtasks: (fablePlan.subtasks || []).length },
    sol: { ok: solOk, model: 'gpt-5.6-sol', effort: 'ultra', summaryPath: consultSummaryPath, logPath: consultLogPath },
  },
  next: 'Show the report to the user and STOP. Only after the user explicitly approves IN THIS SESSION, run orchestrate_workflow.js with args.plan (this exact object), args.approval = { token: approval_token, words: "<the user\'s verbatim approval>" }, and args.revisions for any requested edits. No changes until then.',
}
