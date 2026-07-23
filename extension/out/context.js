"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMaxContextLines = getMaxContextLines;
exports.buildPayload = buildPayload;
exports.applyContext = applyContext;
const vscode = __importStar(require("vscode"));
const SELECTION_CONTEXT_LINES = 50;
function getMaxContextLines() {
    return vscode.workspace.getConfiguration('bankLocal').get('maxContextLines', 400);
}
/**
 * Captures the active editor's state into a ChatPayload. Every field but `prompt`
 * is null/empty when no editor is open — never throws. file_content comes from the
 * in-memory buffer (document.getText()), not disk, so unsaved edits are included.
 */
function buildPayload(prompt, maxContextLines) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        return { prompt, selection: null, file_path: null, file_content: null, language: null, open_files: [], truncated: false };
    }
    const document = editor.document;
    const fullText = document.getText();
    const lines = fullText.split('\n');
    const selectionText = editor.selection.isEmpty ? null : document.getText(editor.selection);
    const file_path = vscode.workspace.asRelativePath(document.uri, false);
    const language = document.languageId;
    const open_files = vscode.window.visibleTextEditors.map((e) => vscode.workspace.asRelativePath(e.document.uri, false));
    let file_content;
    let truncated = false;
    if (lines.length > maxContextLines) {
        truncated = true;
        if (selectionText) {
            const startLine = Math.max(0, editor.selection.start.line - SELECTION_CONTEXT_LINES);
            const endLine = Math.min(lines.length, editor.selection.end.line + SELECTION_CONTEXT_LINES + 1);
            const prefix = startLine > 0 ? '// ...truncated\n' : '';
            const suffix = endLine < lines.length ? '\n// ...truncated' : '';
            file_content = prefix + lines.slice(startLine, endLine).join('\n') + suffix;
        }
        else {
            file_content = lines.slice(0, maxContextLines).join('\n') + '\n// ...truncated';
        }
    }
    else {
        file_content = fullText;
    }
    return { prompt, selection: selectionText, file_path, file_content, language, open_files, truncated };
}
/** Folds a ChatPayload's captured context into the message text sent to the model. */
function applyContext(payload) {
    if (!payload.file_path) {
        return payload.prompt;
    }
    const lang = payload.language ?? '';
    const lines = [`Active file: ${payload.file_path}${payload.language ? ` (${payload.language})` : ''}`];
    if (payload.open_files.length > 0) {
        lines.push(`Open files: ${payload.open_files.join(', ')}`);
    }
    if (payload.selection) {
        lines.push('Selected code:', '```' + lang, payload.selection, '```');
    }
    else if (payload.file_content) {
        lines.push(`File content${payload.truncated ? ' (truncated)' : ''}:`, '```' + lang, payload.file_content, '```');
    }
    return lines.join('\n') + '\n\n' + payload.prompt;
}
//# sourceMappingURL=context.js.map