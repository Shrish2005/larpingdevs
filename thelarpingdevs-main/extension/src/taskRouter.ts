import { ModelSpec, Role, RoutingConfig, modelsForRole } from './router';

export const AUTO_MODEL_ID = 'auto';

export interface RouteContext {
  role: Role;
  /** "auto" or a specific ModelSpec.id the user picked in the UI. */
  requestedModelId: string;
  prompt: string;
  /** Local tool-call/parse failures seen so far in this session, for this role. */
  recentLocalFailures: number;
}

export interface RouteDecision {
  model: ModelSpec;
  /** Human-readable explanation shown in the UI so routing choices are never a black box. */
  reason: string;
}

// Matches actual code shapes (a real function/class/def declaration, an import statement, a fenced
// code block) rather than incidental English prose that happens to contain the word "function" or
// "class" (e.g. "the function that renders X" is not code and should not count as a code signal).
const CODE_SIGNAL_RE =
  /```|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[{:(]|\bdef\s+\w+\s*\(|\bimport\s+[\w{*'"]|\brefactor\b|\bmigrate\b|\barchitecture\b|\btest suite\b/i;
const HARD_SIGNAL_RE =
  /across (the )?(codebase|repo|project)|entire (codebase|project)|large refactor|concurrency|race condition|security (audit|review)|performance (issue|regression)|comprehensive|deep dive|design (a|the) (system|architecture)/i;

/**
 * Cheap heuristic complexity score, not a model call — keeps auto-routing
 * free to evaluate. Longer / code-shaped / explicitly "hard" prompts score
 * higher and are more likely to justify a cloud model's cost.
 */
export function estimateComplexity(prompt: string): number {
  let score = 0;
  if (prompt.length > 400) {
    score += 2;
  }
  if (prompt.length > 1200) {
    score += 2;
  }
  if (CODE_SIGNAL_RE.test(prompt)) {
    score += 2;
  }
  if (HARD_SIGNAL_RE.test(prompt)) {
    score += 3;
  }
  return score;
}

/**
 * Decides which model handles a request. Mirrors how Claude Code scales
 * effort to task difficulty, but the lever here is *which model runs at
 * all*: default to the free local model, and only pay for a cloud model
 * when the user asked for one explicitly, local tool-calling has been
 * failing, or the prompt looks hard enough to be worth the cost.
 */
export function chooseModel(models: ModelSpec[], routing: RoutingConfig, ctx: RouteContext): RouteDecision {
  const candidates = modelsForRole(models, ctx.role);
  if (candidates.length === 0) {
    throw new Error(`No model is configured for role "${ctx.role}".`);
  }

  if (ctx.requestedModelId !== AUTO_MODEL_ID) {
    const explicit = candidates.find((m) => m.id === ctx.requestedModelId);
    if (explicit) {
      return { model: explicit, reason: 'you selected this model' };
    }
  }

  const local = candidates.filter((m) => m.tier === 'local');
  const cloud = [...candidates.filter((m) => m.tier === 'cloud')].sort((a, b) => a.costPerMInput - b.costPerMInput);

  const failureEscalate = ctx.recentLocalFailures >= routing.escalation.maxLocalToolFailures;
  const complexity = estimateComplexity(ctx.prompt);
  const complexityEscalate = complexity >= routing.escalation.complexityEscalateThreshold;

  if (!failureEscalate && !complexityEscalate && local.length > 0) {
    return { model: local[0], reason: 'auto: local model (free) — task looks routine' };
  }

  if (cloud.length > 0) {
    if (failureEscalate) {
      return {
        model: cloud[0],
        reason: `auto: escalated to cloud after ${ctx.recentLocalFailures} local tool-call failures`,
      };
    }
    return {
      model: cloud[0],
      reason: `auto: escalated to cloud — complexity score ${complexity} (threshold ${routing.escalation.complexityEscalateThreshold})`,
    };
  }

  if (local.length > 0) {
    return { model: local[0], reason: 'auto: local model (no cloud model configured to escalate to)' };
  }

  throw new Error(`No model is configured for role "${ctx.role}".`);
}

/**
 * The cloud model auto-routing would have escalated to for this role, used
 * as the "what would this have cost on the expensive model" baseline for
 * savings tracking when a local model actually handles the request.
 */
export function cheapestCloudModel(models: ModelSpec[], role: Role): ModelSpec | undefined {
  const candidates = modelsForRole(models, role).filter((m) => m.tier === 'cloud');
  return [...candidates].sort((a, b) => a.costPerMInput - b.costPerMInput)[0];
}
