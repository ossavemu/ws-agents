/**
 * Sales evaluation of the customer assistant against the real model.
 *
 * Scripted chats (scripts/eval/scenarios.ts) gate: a scenario passes only when all k runs
 * pass (pass^k, as in tau-bench), because a customer meets one run, not the average.
 * Simulated customers and a rubric judge (scripts/eval/simulate.ts) explore. The
 * simulator and the judge run on Gemini, another family than the assistant's free models.
 * Nothing is sent to WhatsApp and nothing is written to the database.
 *
 *   pnpm --filter @ws-agents/daemon eval:sales [--runs 3] [--only id] [--area cita]
 *     [--model <openrouter id>] [--sim] [--judge] [--concurrency 2] [--out report.json]
 */
import { writeFileSync } from 'node:fs'
import { loadRootEnv } from '@ws-agents/core/env'
import type { ChatFn } from '../src/agent/llm.ts'
import { DailyTokens } from '../src/agent/budget.ts'
import { GEMINI_OPENAI_URL, OPENAI_URL, createAssistantChat, createChat } from '../src/agent/llm.ts'
import { loadConfig } from '../src/config.ts'
import type { Scenario } from './eval/scenarios.ts'
import { SCENARIOS, setPrevious } from './eval/scenarios.ts'
import type { Grade } from './eval/simulate.ts'
import { PERSONAS, grade, runPersona } from './eval/simulate.ts'
import type { Reply } from './eval/world.ts'
import { customerSays, followUp, newChat } from './eval/world.ts'

type Run = { failures: string[]; transcript: string[]; replies: Reply[]; grade?: Grade | null; error?: string }

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}
const has = (name: string) => process.argv.includes(`--${name}`)

async function runScenario(agent: ChatFn, scenario: Scenario): Promise<Run> {
  const chat = newChat(scenario.biz, scenario.existing ?? null)
  const failures: string[] = []
  const transcript: string[] = []
  const replies: Reply[] = []
  for (const [index, step] of scenario.steps.entries()) {
    const before = chat.history.findLast((item) => item.author === 'assistant')?.body ?? ''
    let reply: Reply
    if ('say' in step) {
      reply = await customerSays(agent, chat, step.say, scenario.customerName)
      transcript.push(`  Cliente: ${step.say}`)
    } else {
      reply = await followUp(agent, chat, step.followUp)
      transcript.push(`  [${step.followUp === 1 ? '5 min' : '2 h'} sin respuesta]`)
    }
    replies.push(reply)
    transcript.push(
      `  ${chat.biz.assistantName}: ${reply.text.replaceAll('\n', ' / ')}${tags(reply)}  (${reply.model}, ${reply.ms} ms)`,
    )
    // Scenarios run concurrently: set the previous message right before its checks.
    setPrevious(before)
    for (const item of step.checks) {
      if (!item.ok(reply)) failures.push(`turn ${index + 1}: ${item.name}`)
    }
  }
  return { failures, transcript, replies }
}

function tags(reply: Reply): string {
  const parts = reply.actions.map((a) =>
    a.kind === 'book' ? `book ${a.date} ${a.minute / 60}h ${a.name}` : a.kind === 'gap' ? `gap ${a.topic}` : a.kind,
  )
  if (reply.booked) parts.push(`BOOKED ${reply.booked.date} ${reply.booked.label} ${reply.booked.name}`)
  if (reply.cancelled) parts.push('CANCELLED')
  return parts.length ? `  {${parts.join(', ')}}` : ''
}

/** Runs tasks with at most `limit` at once, keeping their order. */
async function pool<T>(items: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await items[index]!()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!
}

loadRootEnv()
const config = loadConfig()
const k = Number(flag('runs')) || 3
const only = flag('only')
const area = flag('area')
const forced = flag('model')
const concurrency = Number(flag('concurrency')) || 2
const say = (line: string) => process.stdout.write(`${line}\n`)

const google = { apiKey: config.media.googleApiKey, models: config.media.googleModels }
// The evaluation spends from the same daily OpenAI budget as the daemon.
const budget = new DailyTokens(config.openai.dailyTokens, config.openai.usageFile)
const openai = { apiKey: config.openai.apiKey, models: config.openai.models, budget }
/** OpenAI model ids have no provider prefix ("gpt-5.4-mini"); OpenRouter ones do ("z-ai/glm-5.3:free"). */
const onOpenAi = (model: string) => !model.includes('/') && /^(gpt|o\d)/.test(model)
// With --model the assistant runs on that model alone, to compare models fairly.
const agent: ChatFn = forced
  ? onOpenAi(forced)
    ? createChat(
        { ...config.llm, baseUrl: OPENAI_URL, apiKey: config.openai.apiKey, models: [forced] },
        fetch,
        Date.now,
        budget,
      )
    : createChat({ ...config.llm, models: [forced] })
  : createAssistantChat(config.llm, google, fetch, openai)
const gemini = google.apiKey
  ? createChat({
      baseUrl: GEMINI_OPENAI_URL,
      apiKey: google.apiKey,
      models: google.models,
      timeoutMs: 60_000,
    })
  : null

const scenarios = SCENARIOS.filter((item) => (!only || item.id.includes(only)) && (!area || item.area === area))
say(`${scenarios.length} scenarios x ${k} runs${forced ? ` on ${forced}` : ''}`)

const tasks = scenarios.flatMap((scenario) =>
  Array.from({ length: k }, (_, run) => async (): Promise<[Scenario, Run]> => {
    try {
      const result = await runScenario(agent, scenario)
      // One grade per scenario: the judge shares the free Gemini quota with the live fallback.
      if (has('judge') && gemini && run === 0) {
        result.grade = await grade(gemini, scenario.biz, result.transcript).catch(() => null)
      }
      return [scenario, result]
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return [scenario, { failures: [], transcript: [], replies: [], error: message }]
    }
  }),
)
const done = await pool(tasks, concurrency)

const byScenario = new Map<string, Run[]>()
for (const [scenario, run] of done) byScenario.set(scenario.id, [...(byScenario.get(scenario.id) ?? []), run])

const failedChecks = new Map<string, number>()
const models = new Map<string, number>()
const latencies: number[] = []
const grades: Grade[] = []
let passK = 0
let passOne = 0
let total = 0
let errors = 0
const areas = new Map<string, { pass: number; total: number }>()

function countReplies(replies: Reply[]): void {
  for (const reply of replies) {
    models.set(reply.model, (models.get(reply.model) ?? 0) + 1)
    latencies.push(reply.ms)
  }
}

for (const scenario of scenarios) {
  const runs = byScenario.get(scenario.id) ?? []
  const valid = runs.filter((run) => !run.error)
  errors += runs.length - valid.length
  const passed = valid.filter((run) => run.failures.length === 0).length
  total += valid.length
  passOne += passed
  const allPassed = valid.length === k && passed === k
  if (allPassed) passK += 1
  const stats = areas.get(scenario.area) ?? { pass: 0, total: 0 }
  areas.set(scenario.area, { pass: stats.pass + (allPassed ? 1 : 0), total: stats.total + 1 })
  for (const run of valid) {
    for (const failure of run.failures) {
      const name = failure.replace(/^turn \d+: /, '')
      failedChecks.set(name, (failedChecks.get(name) ?? 0) + 1)
    }
    countReplies(run.replies)
    if (run.grade) grades.push(run.grade)
  }
  for (const [index, run] of runs.entries()) {
    if (run.error) {
      say(`ERROR ${scenario.id} (run ${index + 1}): ${run.error}`)
    } else if (run.failures.length > 0) {
      say(`FAIL ${scenario.id} (run ${index + 1})`)
      for (const line of run.transcript) say(line)
      for (const failure of run.failures) say(`    x ${failure}`)
    }
  }
  say(`${allPassed ? 'PASS' : 'MISS'} ${passed}/${k}  [${scenario.area}] ${scenario.id}`)
}

const personaResults: { id: string; passed: number; runs: number }[] = []
if (has('sim') && gemini) {
  say('\nSimulated customers')
  const personaTasks = PERSONAS.filter((item) => !only || item.id.includes(only)).flatMap((persona) =>
    Array.from({ length: k }, () => async () => {
      try {
        const result = await runPersona(agent, gemini, persona)
        const verdict = await grade(gemini, persona.biz, result.transcript).catch(() => null)
        if (verdict) grades.push(verdict)
        return { persona, ...result, error: '' }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { persona, transcript: [], replies: [], failures: [], error: message }
      }
    }),
  )
  // One at a time: the simulator and the judge both run on the free Gemini quota.
  const personaRuns = await pool(personaTasks, 1)
  for (const persona of PERSONAS) {
    const runs = personaRuns.filter((run) => run.persona === persona)
    if (runs.length === 0) continue
    for (const run of runs) {
      if (run.error) {
        say(`ERROR ${persona.id}: ${run.error}`)
      } else if (run.failures.length > 0) {
        say(`FAIL ${persona.id}`)
        for (const line of run.transcript) say(line)
        for (const failure of run.failures) say(`    x ${failure}`)
      }
      countReplies(run.replies)
    }
    const passed = runs.filter((run) => !run.error && run.failures.length === 0).length
    say(`${passed === runs.length ? 'PASS' : 'MISS'} ${passed}/${runs.length}  [simulado] ${persona.id}`)
    personaResults.push({ id: persona.id, passed, runs: runs.length })
  }
}

const mean = (pick: (item: Grade) => number) =>
  grades.length ? Math.round((grades.reduce((sum, item) => sum + pick(item), 0) / grades.length) * 10) / 10 : null
const report = {
  scenarios: scenarios.length,
  k,
  passK: `${passK}/${scenarios.length}`,
  passOnePercent: total ? Math.round((passOne / total) * 100) : 0,
  errors,
  areas: Object.fromEntries([...areas].map(([name, stats]) => [name, `${stats.pass}/${stats.total}`])),
  failedChecks: Object.fromEntries([...failedChecks].toSorted((a, b) => b[1] - a[1])),
  models: Object.fromEntries([...models].toSorted((a, b) => b[1] - a[1])),
  latencyMs: { p50: percentile(latencies, 50), p90: percentile(latencies, 90) },
  judge: grades.length
    ? {
        graded: grades.length,
        cierre: mean((item) => item.cierre),
        exactitud: mean((item) => item.exactitud),
        tono: mean((item) => item.tono),
        brevedad: mean((item) => item.brevedad),
        notas: grades
          .map((item) => item.nota)
          .filter(Boolean)
          .slice(0, 15),
      }
    : null,
  simulated: personaResults,
}
say(`\n${JSON.stringify(report, null, 2)}`)
const out = flag('out')
if (out) writeFileSync(out, JSON.stringify(report, null, 2))
process.exit(passK === scenarios.length ? 0 : 1)
