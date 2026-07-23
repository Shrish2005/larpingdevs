"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withStatusTimeout = withStatusTimeout;
const STATUS_CHECK_TIMEOUT_MS = 4000;
/**
 * Bounds a status probe so an unreachable or silently-dropping endpoint
 * (wrong host, firewall black-holing the connection, etc.) reports
 * "unreachable" within a few seconds instead of hanging the whole panel.
 */
async function withStatusTimeout(probe, label) {
    return Promise.race([
        probe(),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, detail: `${label} timed out after ${STATUS_CHECK_TIMEOUT_MS}ms` }), STATUS_CHECK_TIMEOUT_MS)),
    ]);
}
//# sourceMappingURL=types.js.map