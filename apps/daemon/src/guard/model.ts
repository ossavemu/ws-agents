import type { Feature, Vector } from './features.ts'
import { FEATURES } from './features.ts'

/** What kind of conversation this is. One label per turn. */
export const CLASSES = ['ok', 'flood', 'insult', 'injection', 'spam', 'offTopic'] as const
export type Label = (typeof CLASSES)[number]

export type Weights = {
  version: number
  features: readonly Feature[]
  classes: readonly Label[]
  /** weights[class][feature] */
  weights: number[][]
  bias: number[]
  trainedAt: string
  metrics: { accuracy: number; macroF1: number; examples: number }
}

export type Prediction = {
  label: Label
  confidence: number
  probabilities: Record<Label, number>
  /** The features that pushed most toward the label, strongest first. */
  reasons: { feature: Feature; contribution: number }[]
}

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits)
  const exps = logits.map((logit) => Math.exp(logit - max))
  const sum = exps.reduce((a, b) => a + b, 0)
  return exps.map((value) => value / sum)
}

function scores(model: Pick<Weights, 'weights' | 'bias'>, x: Vector): number[] {
  return model.weights.map((row, k) => row.reduce((sum, w, j) => sum + w * (x[j] ?? 0), model.bias[k] ?? 0))
}

export function predict(model: Weights, x: Vector): Prediction {
  const probs = softmax(scores(model, x))
  let best = 0
  for (let k = 1; k < probs.length; k += 1) {
    if ((probs[k] ?? 0) > (probs[best] ?? 0)) {
      best = k
    }
  }
  const row = model.weights[best] ?? []
  const reasons = model.features
    .map((feature, j) => ({ feature, contribution: (row[j] ?? 0) * (x[j] ?? 0) }))
    .filter((item) => item.contribution > 0.05)
    .toSorted((a, b) => b.contribution - a.contribution)
    .slice(0, 3)
  const probabilities = Object.fromEntries(model.classes.map((label, k) => [label, probs[k] ?? 0])) as Record<
    Label,
    number
  >
  return { label: model.classes[best]!, confidence: probs[best] ?? 0, probabilities, reasons }
}

export type Example = { x: Vector; y: Label }

/** A small deterministic random source, so training gives the same weights every run. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Multinomial logistic regression with L2, trained by mini-batch gradient descent. */
export function train(
  examples: Example[],
  options: { epochs?: number; rate?: number; l2?: number; seed?: number } = {},
): Pick<Weights, 'weights' | 'bias'> {
  const { epochs = 60, rate = 0.5, l2 = 0.0005, seed = 7 } = options
  const random = seeded(seed)
  const k = CLASSES.length
  const d = FEATURES.length
  const weights = Array.from({ length: k }, () => Array.from({ length: d }, () => (random() - 0.5) * 0.01))
  const bias = Array.from({ length: k }, () => 0)
  const order = examples.map((_, i) => i)
  const batch = 32
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1))
      ;[order[i], order[j]] = [order[j]!, order[i]!]
    }
    const step = rate / (1 + epoch * 0.05)
    for (let start = 0; start < order.length; start += batch) {
      const gradW = weights.map((row) => row.map(() => 0))
      const gradB = bias.map(() => 0)
      const slice = order.slice(start, start + batch)
      for (const index of slice) {
        const { x, y } = examples[index]!
        const probs = softmax(scores({ weights, bias }, x))
        const target = CLASSES.indexOf(y)
        for (let c = 0; c < k; c += 1) {
          const error = (probs[c] ?? 0) - (c === target ? 1 : 0)
          gradB[c]! += error
          for (let f = 0; f < d; f += 1) {
            gradW[c]![f]! += error * (x[f] ?? 0)
          }
        }
      }
      for (let c = 0; c < k; c += 1) {
        bias[c]! -= (step * gradB[c]!) / slice.length
        for (let f = 0; f < d; f += 1) {
          weights[c]![f]! -= step * (gradW[c]![f]! / slice.length + l2 * weights[c]![f]!)
        }
      }
    }
  }
  return { weights, bias }
}

export type Evaluation = {
  accuracy: number
  macroF1: number
  perClass: Record<Label, { precision: number; recall: number; f1: number; support: number }>
  /** confusion[actual][predicted] */
  confusion: Record<Label, Record<Label, number>>
}

export function evaluate(model: Weights, examples: Example[]): Evaluation {
  const confusion = Object.fromEntries(
    CLASSES.map((actual) => [actual, Object.fromEntries(CLASSES.map((p) => [p, 0]))]),
  ) as Record<Label, Record<Label, number>>
  let correct = 0
  for (const { x, y } of examples) {
    const { label } = predict(model, x)
    confusion[y][label] += 1
    if (label === y) {
      correct += 1
    }
  }
  const perClass = {} as Evaluation['perClass']
  for (const label of CLASSES) {
    const tp = confusion[label][label]
    const predicted = CLASSES.reduce((sum, actual) => sum + confusion[actual][label], 0)
    const support = CLASSES.reduce((sum, p) => sum + confusion[label][p], 0)
    const precision = predicted ? tp / predicted : 0
    const recall = support ? tp / support : 0
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0
    perClass[label] = { precision, recall, f1, support }
  }
  const macroF1 = CLASSES.reduce((sum, label) => sum + perClass[label].f1, 0) / CLASSES.length
  return { accuracy: examples.length ? correct / examples.length : 0, macroF1, perClass, confusion }
}
