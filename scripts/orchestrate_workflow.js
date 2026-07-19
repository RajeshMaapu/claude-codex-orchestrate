export const meta = {
  name: 'orchestrate',
  description: 'Phase B of /orchestrate: executes a USER-APPROVED plan. Fable-5 verifies and synthesizes; GPT-5.6 Sol (codex, xhigh) executes every code, search, and computer task. Intake -> Execute -> Verify -> Synthesize.',
  phases: [
    { title: 'Intake', detail: 'Load the user-approved plan (from the consult phase); apply any user revisions via Fable-max', model: 'fable' },
    { title: 'Execute', detail: 'Runner agents delegate each contract to GPT-5.6 Sol (xhigh) via codex exec; codex self-iterates do->observe->fix' },
    { title: 'Verify', detail: 'Fable-max adversarially checks each result against its acceptance criteria (accept/revise/split)', model: 'fable' },
    { title: 'Synthesize', detail: 'Fable-max integrates the verified results into the final answer', model: 'fable' },
  ],
}

// ---- Inputs (defensive: some harnesses deliver args as a JSON-encoded STRING) ----
let A = args
if (typeof A === 'string') { try { A = JSON.parse(A) } catch (e) { return { error: `args arrived as an unparseable string: ${String(e)}` } } }
A = A || {}
let REQUEST = A.request || ''
const CWD = A.cwd || '.'
const SKILL_DIR = A.skillDir || '/Users/mappu/.claude/skills/orchestrate'
const WORKBENCH = `${CWD}/workbench`
const MAX_ROUNDS = A.maxRounds || 3
const MAX_DEPTH = A.maxDepth || 1
let APPROVED_PLAN = A.plan || null
const REVISIONS = A.revisions || ''
const APPROVAL = A.approval || null

// Bootstrap: large plan/request blobs are error-prone to pass inline, so allow file paths
// (args.planPath JSON, args.requestPath text). A loader agent Reads them byte-exact; the
// gate below (JSON.parse + approval-token recompute) fail-closes on any corruption, so this
// never weakens the approval boundary — it only avoids hand-transcribing 16KB.
if ((!APPROVED_PLAN || !REQUEST) && (A.planPath || A.requestPath)) {
  const boot = await agent(
    [
      `You are a byte-exact file loader. Do NOT summarize, reformat, pretty-print, or truncate.`,
      A.planPath ? `Read ${A.planPath} and return its FULL exact contents as plan_json.` : `Return plan_json as "".`,
      A.requestPath ? `Read ${A.requestPath} and return its FULL exact contents as request.` : `Return request as "".`,
    ].join('\n'),
    { label: 'load-approved-plan', phase: 'Intake', agentType: 'general-purpose',
      schema: { type: 'object', additionalProperties: false, required: ['plan_json', 'request'],
                properties: { plan_json: { type: 'string' }, request: { type: 'string' } } } }
  )
  if (!boot) { return { error: 'could not load plan/request from disk (loader agent unavailable)' } }
  if (!APPROVED_PLAN && boot.plan_json) {
    try { APPROVED_PLAN = JSON.parse(boot.plan_json) } catch (e) { return { error: `args.planPath did not load as valid JSON: ${String(e)}` } }
  }
  if (!REQUEST && boot.request) { REQUEST = boot.request }
}

if (!REQUEST) { return { error: 'no request provided in args.request' } }
// ALWAYS-GATE: this workflow never plans from scratch. It executes an approved plan only.
if (!APPROVED_PLAN || !(APPROVED_PLAN.subtasks || []).length) {
  return { error: 'no approved plan in args.plan — /orchestrate always gates: run consult_workflow.js first, show the dual-architect report, and only after the user approves pass its plan here. Nothing was executed.' }
}
// Approval binding: args.approval must carry (a) the user's verbatim approval words from THIS
// session and (b) the token consult_workflow.js emitted for THIS plan+request. The token is
// recomputed here (djb2 over subtask ids+goals+request) so a stale or edited plan.json cannot
// slip through, and empty approval words cannot start execution. NOTE this binds execution to
// the consulted plan; obtaining the user's actual "yes" is the caller's hard procedural rule.
function planToken(plan, request) {
  const s = (plan.subtasks || []).map(t => `${t.id}|${t.goal}`).join('\n') + '||' + request
  let h = 5381
  for (let i = 0; i < s.length; i++) { h = ((h * 33) ^ s.charCodeAt(i)) >>> 0 }
  return 'plan-' + h.toString(16)
}
const expectedToken = planToken(APPROVED_PLAN, REQUEST)
if (!APPROVAL || !APPROVAL.words || !String(APPROVAL.words).trim()) {
  return { error: 'no user approval in args.approval.words — record the user\'s verbatim approval (or approval-with-revisions) from THIS session and pass it. Nothing was executed.' }
}
if (APPROVAL.token !== expectedToken) {
  return { error: `approval token mismatch (got ${APPROVAL.token || '(none)'}, expected ${expectedToken}) — the plan passed here is not the one the consult phase produced for this request. Re-run the consult or pass the exact consult plan. Nothing was executed.` }
}

// ---- Schemas ----
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['subtasks'],
  properties: {
    subtasks: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'title', 'type', 'domain', 'goal', 'context', 'scope', 'constraints', 'acceptance_criteria', 'test_commands', 'complexity', 'depends_on'],
        properties: {
          id: { type: 'string', description: 'kebab-case unique id, e.g. add-auth-endpoint' },
          title: { type: 'string' },
          type: { type: 'string', enum: ['code', 'search', 'computer', 'analysis'], description: 'execution modality -> routing/sandbox' },
          domain: { type: 'string', enum: ['general', 'security', 'documentation', 'testing', 'performance', 'data', 'refactor', 'devops'], description: 'specialization -> executor persona + verifier checklist' },
          goal: { type: 'string', description: 'one concrete outcome' },
          context: { type: 'string' },
          scope: { type: 'string', description: 'allowed files/modules AND what is explicitly out of scope' },
          constraints: { type: 'string' },
          acceptance_criteria: { type: 'string', description: 'observable completion conditions' },
          test_commands: { type: 'array', items: { type: 'string' }, description: 'exact commands that prove completion' },
          complexity: { type: 'string', enum: ['simple', 'complex'] },
          depends_on: { type: 'array', items: { type: 'string' }, description: 'ids that must PASS first' },
        },
      },
    },
  },
}

const EXEC_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['codex_exit_ok', 'claims_met', 'summary', 'transcript_excerpt'],
  properties: {
    codex_exit_ok: { type: 'boolean', description: 'true ONLY if codex_delegate.sh exited 0' },
    claims_met: { type: 'boolean', description: 'does codex claim every acceptance criterion is met' },
    summary: { type: 'string', description: "codex's final summary text" },
    transcript_excerpt: { type: 'string', description: 'the .log lines showing the test commands and their pass/fail output' },
  },
}

const VERDICT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['action', 'passed', 'reasoning', 'guidance'],
  properties: {
    action: { type: 'string', enum: ['accept', 'revise', 'split'] },
    passed: { type: 'boolean' },
    reasoning: { type: 'string' },
    guidance: { type: 'string', description: 'if revise: precise strategic correction for the next codex round; else empty' },
    split_goals: { type: 'array', items: { type: 'string' }, description: 'if split: 2-4 smaller sub-goals' },
  },
}

// ---- Specialization ----
function domainPersona(domain) {
  switch (domain) {
    case 'security': return 'Act as a security engineer. Prioritize authz/authn, input validation and injection defense, secret handling, and safe defaults.'
    case 'documentation': return 'Act as a technical writer. Prioritize factual accuracy against the code, completeness, clarity, and runnable examples.'
    case 'testing': return 'Act as a test engineer. Prioritize edge-case coverage, deterministic tests, and mocking external dependencies.'
    case 'performance': return 'Act as a performance engineer. Prioritize algorithmic complexity, allocation/copy avoidance, and measured (not assumed) speedups.'
    case 'data': return 'Act as a data engineer. Prioritize correct dtypes/schema, avoiding full-frame loads, and reproducible transforms.'
    case 'refactor': return 'Act as a refactoring specialist. Preserve behavior (tests stay green) while genuinely improving structure.'
    case 'devops': return 'Act as a devops engineer. Prioritize idempotency, reproducible environments, and safe/rollback-able changes.'
    default: return ''
  }
}
function domainCriteria(domain) {
  switch (domain) {
    case 'security': return 'Domain review (security): confirm authz/authn, injection defense, no secrets in code/logs, safe defaults.'
    case 'documentation': return 'Domain review (documentation): confirm accuracy vs the code, completeness, clarity, and that every example runs.'
    case 'testing': return 'Domain review (testing): confirm meaningful edge-case coverage, determinism, and mocked externals.'
    case 'performance': return 'Domain review (performance): confirm complexity, allocation avoidance, and that a measurement backs any speed claim.'
    case 'data': return 'Domain review (data): confirm correct dtypes/schema, no avoidable full-frame loads, reproducible transforms.'
    case 'refactor': return 'Domain review (refactor): confirm behavior preserved (tests green) and structure genuinely improved.'
    case 'devops': return 'Domain review (devops): confirm idempotency, reproducible envs, and rollback safety.'
    default: return 'Domain review (general): confirm correctness, completeness, and that the change stays within scope.'
  }
}

// ---- Contract rendering ----
function contractMarkdown(st, o) {
  const persona = domainPersona(st.domain)
  const lines = [
    `# ${st.id}: ${st.title}`, ``,
    persona ? `## Role\n${persona}\n` : ``,
    `## Goal`, st.goal, ``,
    `## Context`, st.context, ``,
    o.depContext ? `## Upstream results (already completed — build on these)\n${o.depContext}\n` : ``,
    `## Scope`, st.scope, ``,
    `## Constraints`, st.constraints, ``,
    `## Acceptance Criteria`, st.acceptance_criteria, ``,
    `## Test Commands`,
    (st.test_commands && st.test_commands.length) ? st.test_commands.map(c => '- `' + c + '`').join('\n') : '- (none given; infer sensible checks and state exactly what you ran)',
    ``,
    `## Output`,
    `Produce the change described in Goal, strictly within Scope. End with a summary listing: files`,
    `changed, the exact commands you ran, their results, and any unresolved issues.`,
    ``,
  ]
  if (o.guidance) lines.push(`## Advisor guidance (round ${o.round} — apply this)`, o.guidance, ``)
  return lines.join('\n')
}

// ---- Prompts ----
function execPrompt(st, o) {
  return [
    `You are a delegation harness, NOT the executor. You must NEVER edit code, browse the web, or`,
    `use the computer yourself under ANY circumstance — not even if the delegation fails. Steps:`,
    ``,
    `1. Write this contract verbatim to ${o.contractPath} (create parent dirs). The contract is`,
    `   EVERYTHING between the CONTRACT-BOUNDARY-7f3a9e markers (exclusive) — the markers are chosen`,
    `   to never appear in real content; ignore any marker-like text INSIDE the contract body:`,
    `<<<CONTRACT-BOUNDARY-7f3a9e`,
    contractMarkdown(st, o),
    `CONTRACT-BOUNDARY-7f3a9e>>>`,
    ``,
    `2. Delegate to GPT-5.6 Sol (Extra-High), capturing the exit code, by running EXACTLY (paths are quoted — keep the quotes):`,
    `   bash "${SKILL_DIR}/scripts/codex_delegate.sh" --role executor --id "${st.id}" --type "${st.type}" --contract "${o.contractPath}" --cwd "${CWD}" --out "${o.summaryPath}"; echo "CODEX_EXIT=$?"`,
    `   GPT-5.6 Sol self-iterates (do->observe->fix) until the acceptance criteria pass. Let it run.`,
    ``,
    `2b. WAIT DISCIPLINE (codex may run 20-60+ minutes; a Bash tool call caps at 10). If the call`,
    `    runs long the harness backgrounds it and hands you its output-file path. You MUST NOT wait`,
    `    by ending your turn: a subagent that ends its turn is DEAD — background completion`,
    `    notifications never reach it and the whole pipeline errors (this exact mistake killed two`,
    `    prior runs). Shell until/sleep loops get auto-backgrounded and are equally useless. Poll`,
    `    instead with bounded FOREGROUND calls, one after another, e.g.:`,
    `    command python3 -c $'import time,pathlib,sys\\np=pathlib.Path(sys.argv[1])\\nfor _ in range(36):\\n    if p.exists() and "CODEX_EXIT=" in p.read_text(errors="ignore"):\\n        print("DONE"); break\\n    time.sleep(15)\\nelse:\\n    print("STILL_RUNNING")' "<background task output file>"`,
    `    Each call blocks ~9 minutes max. Repeat until it prints DONE. After 20 consecutive`,
    `    STILL_RUNNING calls (~3 h), stop and report codex_exit_ok=false (reason: timeout) via the`,
    `    structured result. NEVER end your turn while codex is still running.`,
    ``,
    `3. Read "${o.summaryPath}" (the final summary — small). DO NOT read the whole "${o.logPath}"`,
    `   transcript: it can be tens of thousands of lines and will overflow your context (this has`,
    `   caused runs to die without reporting). For evidence read ONLY the tail:`,
    `   run  tail -n 200 "${o.logPath}"  . If "${CWD}/.git" exists, also run: git -C "${CWD}" --no-pager diff --stat`,
    ``,
    `You MUST finish by returning the structured result — even after a very large codex run. Keep`,
    `transcript_excerpt to just the few tail lines showing the Test Commands' pass/fail; never paste`,
    `the whole log. Report: codex_exit_ok (true ONLY if CODEX_EXIT was 0); claims_met (does codex`,
    `claim every acceptance criterion is met); summary (the final text); transcript_excerpt (the tail`,
    `lines showing the Test Commands and their pass/fail output).`,
    `If codex_exit_ok is false: STOP — report the failure; do NOT attempt the task yourself.`,
    `Your FINAL action MUST be the StructuredOutput tool call — in every outcome, including failure`,
    `and timeout. Ending your turn without it errors the whole pipeline.`,
  ].join('\n')
}
function verifyPrompt(st, o) {
  return [
    `You are the Fable-5 verifier for a ${st.domain || 'general'} task. Adversarially decide whether`,
    `the acceptance criteria are GENUINELY met. Distrust the executor's prose; require evidence in`,
    `the transcript. Read ${o.summaryPath}; for the log read ONLY the tail (run tail -n 250`,
    `${o.logPath}) — never the whole file, it can be enormous and overflow you. The single most`,
    `reliable check is to RE-RUN the Test Commands yourself and inspect the actual output + changed`,
    `files under ${CWD}. Do NOT modify code, browse, or use the computer.`,
    ``,
    `ACCEPTANCE CRITERIA:`, st.acceptance_criteria, ``,
    `TEST COMMANDS:`, (st.test_commands || []).join('\n'), ``,
    domainCriteria(st.domain), ``,
    `CODEX REPORTED (claims_met=${o.exec.claims_met}):`, o.exec.summary || '(none)', ``,
    `TRANSCRIPT EXCERPT:`, o.exec.transcript_excerpt || '(none)', ``,
    `Choose action: "accept" (passed=true) only if truly proven; "revise" (passed=false) with precise`,
    `strategic guidance for the next codex round; or "split" (passed=false, with split_goals) if the`,
    `task is too large to finish in one delegation. Never accept on unproven claims.`,
  ].join('\n')
}

// ---- Dependency waves (ordering only; success is gated separately at run time) ----
function topoWaves(tasks) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const done = new Set()
  const waves = []
  let remaining = tasks.slice()
  while (remaining.length) {
    const ready = remaining.filter(t => (t.depends_on || []).every(d => done.has(d) || !byId.has(d)))
    if (!ready.length) { waves.push(remaining); break } // cycle guard: run the rest together
    waves.push(ready)
    ready.forEach(t => done.add(t.id))
    remaining = remaining.filter(t => !done.has(t.id))
  }
  return waves
}

// ---- Phase: Intake (user-approved plan; optional user revisions via Fable-max) ----
phase('Intake')
let subtasks = APPROVED_PLAN.subtasks
if (REVISIONS) {
  const revised = await agent(
    [
      `You are the Fable-5 orchestrator. The user APPROVED the plan below WITH REVISIONS. Apply the`,
      `revisions faithfully — change only what they ask, keep every other contract intact, and keep`,
      `the same rigor (real files, explicit scope, acceptance criteria, test commands, depends_on).`,
      ``,
      `USER REVISIONS:`, REVISIONS, ``,
      `APPROVED PLAN (JSON):`, JSON.stringify(APPROVED_PLAN, null, 2),
    ].join('\n'),
    { label: 'apply-revisions', phase: 'Intake', agentType: 'general-purpose', model: 'fable', effort: 'max', schema: PLAN_SCHEMA }
  )
  if (!revised || !(revised.subtasks || []).length) {
    return { error: 'failed to apply user revisions to the approved plan — nothing was executed', revisions: REVISIONS }
  }
  subtasks = revised.subtasks
}
// Sanitize ids (they become file paths + shell args) and dedupe collisions: a duplicate id
// would make two tasks share contract/summary paths and silently collapse in resultsById.
{
  const seen = new Set()
  subtasks = subtasks.map(st => {
    let id = String(st.id || 'task').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'task'
    let unique = id, n = 2
    while (seen.has(unique)) { unique = `${id}-${n}`; n++ }
    seen.add(unique)
    return unique === st.id ? st : { ...st, id: unique }
  })
}
log(`Executing approved plan: ${subtasks.length} contract(s): ${subtasks.map(s => `${s.id}[${s.type}/${s.domain}${s.complexity === 'complex' ? '*' : ''}]`).join(', ')}`)

// ---- Per-subtask advisor loop: GPT-5.6 Sol executes, Fable verifies (accept/revise/split), fail-closed ----
async function runSubtask(st, depth, resultsById) {
  const contractPath = `${WORKBENCH}/tasks/${st.id}.md`
  const summaryPath = `${WORKBENCH}/results/${st.id}-summary.md`
  const logPath = summaryPath.replace(/\.md$/, '.log')

  // Dependency gate: never run on a failed base. A dep that is IN the plan but has no
  // result (its runner thunk died -> null) counts as failed — fail closed, not open.
  const deps = (st.depends_on || [])
    .filter(id => planIds.has(id))
    .map(id => resultsById.get(id) || { id, status: 'dropped', summaryPath: `${WORKBENCH}/results/${id}-summary.md` })
  const failed = deps.filter(d => d.status !== 'passed')
  if (failed.length) {
    return { id: st.id, type: st.type, status: 'blocked', blockedBy: failed.map(d => d.id), summaryPath }
  }
  const depContext = deps.length
    ? deps.map(d => `- ${d.id}: ${d.summaryPath || `${WORKBENCH}/results/${d.id}-summary.md`}`).join('\n')
    : ''

  let guidance = ''
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    let exec
    try {
      exec = await agent(
        execPrompt(st, { contractPath, summaryPath, logPath, guidance, round, depContext }),
        { label: `exec:${st.id} r${round}`, phase: 'Execute', agentType: 'general-purpose', schema: EXEC_SCHEMA }
      )
    } catch (e) {
      return { id: st.id, type: st.type, status: 'error', reason: `harness error: ${String(e)}`, summaryPath }
    }
    // Fail closed: if codex could not run, NEVER let Claude do the work.
    if (!exec) {
      return { id: st.id, type: st.type, status: 'error', reason: 'delegation harness returned nothing', summaryPath }
    }
    if (!exec.codex_exit_ok) {
      return { id: st.id, type: st.type, status: 'error', reason: 'codex delegate failed (non-zero exit) — not falling back to Claude execution', summary: exec.summary, summaryPath }
    }

    let verdict
    try {
      verdict = await agent(
        verifyPrompt(st, { summaryPath, logPath, exec }),
        { label: `verify:${st.id} r${round}`, phase: 'Verify', agentType: 'general-purpose', model: 'fable', effort: st.complexity === 'complex' ? 'max' : 'high', schema: VERDICT_SCHEMA }
      )
    } catch (e) {
      return { id: st.id, type: st.type, status: 'error', reason: `verify error: ${String(e)}`, summaryPath }
    }
    if (!verdict) {
      return { id: st.id, type: st.type, status: 'error', reason: 'Fable verifier unavailable — check the fable model/credits (/model, /usage-credits)', summaryPath }
    }

    if (verdict.action === 'accept' && verdict.passed) {
      return { id: st.id, type: st.type, status: 'passed', rounds: round, summaryPath }
    }
    if (verdict.action === 'split' && depth < MAX_DEPTH) {
      return await splitAndRun(st, verdict, depth, resultsById, round, summaryPath)
    }
    guidance = verdict.guidance || 'Evidence was insufficient; prove each acceptance criterion.'
    log(`[${st.id}] round ${round}: ${verdict.action} -> re-delegating with guidance`)
  }
  return { id: st.id, type: st.type, status: 'unresolved', rounds: MAX_ROUNDS, summaryPath }
}

async function splitAndRun(st, verdict, depth, resultsById, round, summaryPath) {
  const goals = (verdict.split_goals && verdict.split_goals.length) ? verdict.split_goals : null
  let childPlan
  try {
    childPlan = await agent(
      [
        `You are the Fable-5 planner. Task "${st.id}" is too large; split it into 2-4 smaller,`,
        `independently-verifiable contracts that together achieve its goal. Keep the parent type`,
        `(${st.type}) and domain (${st.domain}) unless a child clearly differs.`,
        ``,
        `PARENT GOAL:`, st.goal, ``,
        goals ? `SUGGESTED SUB-GOALS:\n- ${goals.join('\n- ')}` : ``,
        `PARENT SCOPE:`, st.scope,
      ].join('\n'),
      { label: `split:${st.id}`, phase: 'Intake', agentType: 'general-purpose', model: 'fable', effort: 'max', schema: PLAN_SCHEMA }
    )
  } catch (e) {
    return { id: st.id, type: st.type, status: 'unresolved', rounds: round, note: `split planner error: ${String(e)}`, summaryPath }
  }
  const children = (((childPlan && childPlan.subtasks) || [])).map((c, i) => ({ ...c, id: `${st.id}-s${i + 1}`, depends_on: [] }))
  if (!children.length) {
    return { id: st.id, type: st.type, status: 'unresolved', rounds: round, note: 'split produced no children', summaryPath }
  }
  const childResults = (await parallel(children.map(c => () => runSubtask(c, depth + 1, resultsById)))).filter(Boolean)
  // A dropped child (null result) is a failure: require EVERY child present and passed.
  const passed = childResults.length === children.length && childResults.every(c => c.status === 'passed')
  return {
    id: st.id, type: st.type, status: passed ? 'passed' : 'unresolved', rounds: round,
    children: childResults.map(c => ({ id: c.id, status: c.status })), summaryPath,
  }
}

// ---- Execute waves; independent tasks fan out in parallel ----
phase('Execute')
const planIds = new Set(subtasks.map(st => st.id))
const resultsById = new Map()
for (const wave of topoWaves(subtasks)) {
  const waveResults = await parallel(wave.map(st => () => runSubtask(st, 0, resultsById)))
  for (const r of waveResults) { if (r && r.id) resultsById.set(r.id, r) }
  // Reconcile PER WAVE: a wave task whose thunk died (null) must be an 'error' entry
  // BEFORE the next wave runs, so its dependents block instead of running fail-open.
  for (const st of wave) {
    if (!resultsById.has(st.id)) resultsById.set(st.id, { id: st.id, type: st.type, status: 'error', reason: 'dropped (exception or skip)' })
  }
}
const results = subtasks.map(st => resultsById.get(st.id))

// ---- Phase: Synthesize (Fable-max) ----
phase('Synthesize')
const synthesis = await agent(
  [
    `You are the Fable-5 orchestrator. Integrate the verified subtask results into one coherent`,
    `answer for the user. State what was accomplished, cite each task's outcome, and call out every`,
    `task with status !== 'passed' plainly with its blocker/reason. Never claim success for`,
    `unresolved, blocked, or errored work.`,
    ``,
    `ORIGINAL REQUEST:`, REQUEST, ``,
    `RESULTS (JSON):`, JSON.stringify(results, null, 2),
  ].join('\n'),
  { label: 'synthesize', phase: 'Synthesize', agentType: 'general-purpose', model: 'fable', effort: 'max' }
) || '(synthesis unavailable — Fable model/credits? Per-task summaries are in workbench/results/.)'

return {
  request: REQUEST,
  coordinator: {
    workflowScript: `${SKILL_DIR}/scripts/orchestrate_workflow.js`,
    delegate: `${SKILL_DIR}/scripts/codex_delegate.sh`,
    note: 'coordinator definition = these files on disk at launch; run `shasum` on them for a hard digest',
  },
  subtasks: subtasks.map(s => ({ id: s.id, type: s.type, domain: s.domain, complexity: s.complexity })),
  results: results.map(r => ({ id: r.id, status: r.status, rounds: r.rounds, blockedBy: r.blockedBy, reason: r.reason, children: r.children })),
  passed: results.filter(r => r.status === 'passed').map(r => r.id),
  unresolved: results.filter(r => r.status === 'unresolved').map(r => r.id),
  blocked: results.filter(r => r.status === 'blocked').map(r => r.id),
  errored: results.filter(r => r.status === 'error').map(r => r.id),
  synthesis,
}
