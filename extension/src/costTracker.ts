import * as vscode from 'vscode';
import { ModelSpec } from './router';

const TOTAL_COST_KEY = 'bankLocal.totalCostUsd';

/** Tracks cumulative $ spend across sessions so cost savings from local-first routing are visible, not assumed. */
export class CostTracker {
  private totalUsd: number;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.totalUsd = context.globalState.get<number>(TOTAL_COST_KEY, 0);
  }

  /** Records one model call's usage, returning that call's cost in USD. */
  record(model: ModelSpec, inputTokens: number, outputTokens: number): number {
    const cost = (inputTokens / 1_000_000) * model.costPerMInput + (outputTokens / 1_000_000) * model.costPerMOutput;
    if (cost > 0) {
      this.totalUsd += cost;
      void this.context.globalState.update(TOTAL_COST_KEY, this.totalUsd);
    }
    return cost;
  }

  get total(): number {
    return this.totalUsd;
  }

  async reset(): Promise<void> {
    this.totalUsd = 0;
    await this.context.globalState.update(TOTAL_COST_KEY, 0);
  }
}
