/**
 * Train the decision model on invented conversations, evaluate it on a held-out set and
 * write src/guard/weights.json. Deterministic: same seed, same weights.
 * Run with: pnpm --filter @ws-agents/daemon guard:train
 */
import { writeFileSync } from 'node:fs'
import { FEATURES } from '../src/guard/features.ts'
import type { Weights } from '../src/guard/model.ts'
import { CLASSES, evaluate, seeded, train } from '../src/guard/model.ts'
import { dataset } from '../src/guard/synthetic.ts'

const say = (line = '') => process.stdout.write(`${line}\n`)
const pct = (value: number) => `${(value * 100).toFixed(1)}%`

const trainSet = dataset(seeded(1), 700)
const testSet = dataset(seeded(2), 200)
const started = performance.now()
const fitted = train(trainSet, { seed: 3 })
const model: Weights = {
  version: 1,
  features: FEATURES,
  classes: CLASSES,
  ...fitted,
  trainedAt: new Date().toISOString().slice(0, 10),
  metrics: { accuracy: 0, macroF1: 0, examples: trainSet.length },
}
const result = evaluate(model, testSet)
model.metrics = {
  accuracy: Number(result.accuracy.toFixed(4)),
  macroF1: Number(result.macroF1.toFixed(4)),
  examples: trainSet.length,
}
model.weights = model.weights.map((row) => row.map((w) => Number(w.toFixed(4))))
model.bias = model.bias.map((b) => Number(b.toFixed(4)))

say(
  `Trained on ${trainSet.length} examples in ${(performance.now() - started).toFixed(0)} ms; tested on ${testSet.length}.`,
)
say(`Accuracy ${pct(result.accuracy)}, macro F1 ${pct(result.macroF1)}`)
say()
say('label       precision  recall   f1')
for (const label of CLASSES) {
  const m = result.perClass[label]
  say(`${label.padEnd(11)} ${pct(m.precision).padStart(8)} ${pct(m.recall).padStart(8)} ${pct(m.f1).padStart(7)}`)
}
say()
say(`confusion (rows: actual, columns: predicted)`)
say(`${''.padEnd(11)}${CLASSES.map((c) => c.slice(0, 7).padStart(8)).join('')}`)
for (const actual of CLASSES) {
  say(`${actual.padEnd(11)}${CLASSES.map((p) => String(result.confusion[actual][p]).padStart(8)).join('')}`)
}
writeFileSync(new URL('../src/guard/weights.json', import.meta.url), `${JSON.stringify(model, null, 2)}\n`)
say()
say('Wrote src/guard/weights.json')
if (result.macroF1 < 0.9) {
  say('Macro F1 is below 0.9: not good enough to ship.')
  process.exit(1)
}
