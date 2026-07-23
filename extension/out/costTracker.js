"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CostTracker = void 0;
const TOTAL_COST_KEY = 'bankLocal.totalCostUsd';
/** Tracks cumulative $ spend across sessions so cost savings from local-first routing are visible, not assumed. */
class CostTracker {
    context;
    totalUsd;
    constructor(context) {
        this.context = context;
        this.totalUsd = context.globalState.get(TOTAL_COST_KEY, 0);
    }
    /** Records one model call's usage, returning that call's cost in USD. */
    record(model, inputTokens, outputTokens) {
        const cost = (inputTokens / 1_000_000) * model.costPerMInput + (outputTokens / 1_000_000) * model.costPerMOutput;
        if (cost > 0) {
            this.totalUsd += cost;
            void this.context.globalState.update(TOTAL_COST_KEY, this.totalUsd);
        }
        return cost;
    }
    get total() {
        return this.totalUsd;
    }
    async reset() {
        this.totalUsd = 0;
        await this.context.globalState.update(TOTAL_COST_KEY, 0);
    }
}
exports.CostTracker = CostTracker;
//# sourceMappingURL=costTracker.js.map