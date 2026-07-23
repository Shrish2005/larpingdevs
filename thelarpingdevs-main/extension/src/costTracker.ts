import * as vscode from 'vscode';
import { ModelSpec } from './router';

const TOTAL_COST_KEY = 'bankLocal.totalCostUsd';
const TOTAL_SAVED_KEY = 'bankLocal.totalSavedUsd';
const LOCAL_CALLS_KEY = 'bankLocal.localCallCount';

function costFor(model: ModelSpec, inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * model.costPerMInput + (outputTokens / 1_000_000) * model.costPerMOutput;
}

/**
 * Tracks cumulative $ spend across sessions so cost savings from local-first
 * routing are visible, not assumed, and also tracks the flip side: what those
 * same local calls would have cost had they been routed to the cloud model
 * auto-routing would otherwise have escalated to.
 */
export class CostTracker {
  private totalUsd: number;
  private savedUsd: number;
  private localCalls: number;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.totalUsd = context.globalState.get<number>(TOTAL_COST_KEY, 0);
    this.savedUsd = context.globalState.get<number>(TOTAL_SAVED_KEY, 0);
    this.localCalls = context.globalState.get<number>(LOCAL_CALLS_KEY, 0);
  }

  /** Records one cloud model call's usage, returning that call's cost in USD. */
  record(model: ModelSpec, inputTokens: number, outputTokens: number): number {
    const cost = costFor(model, inputTokens, outputTokens);
    if (cost > 0) {
      this.totalUsd += cost;
      void this.context.globalState.update(TOTAL_COST_KEY, this.totalUsd);
    }
    return cost;
  }

  /**
   * Records one local (free) model call, crediting the savings ledger with
   * what the same token counts would have cost on `referenceModel` — the
   * cloud tier auto-routing would otherwise have escalated this request to.
   * Returns the hypothetical cost avoided.
   */
  recordLocal(referenceModel: ModelSpec, inputTokens: number, outputTokens: number): number {
    const avoided = costFor(referenceModel, inputTokens, outputTokens);
    this.localCalls += 1;
    void this.context.globalState.update(LOCAL_CALLS_KEY, this.localCalls);
    if (avoided > 0) {
      this.savedUsd += avoided;
      void this.context.globalState.update(TOTAL_SAVED_KEY, this.savedUsd);
    }
    return avoided;
  }

  get total(): number {
    return this.totalUsd;
  }

  get saved(): number {
    return this.savedUsd;
  }

  get localCallCount(): number {
    return this.localCalls;
  }

  async reset(): Promise<void> {
    this.totalUsd = 0;
    this.savedUsd = 0;
    this.localCalls = 0;
    await this.context.globalState.update(TOTAL_COST_KEY, 0);
    await this.context.globalState.update(TOTAL_SAVED_KEY, 0);
    await this.context.globalState.update(LOCAL_CALLS_KEY, 0);
  }
}
