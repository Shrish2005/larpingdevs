import * as vscode from 'vscode';
import { ChatPayload } from './types';

const SELECTION_CONTEXT_LINES = 50;

export function getMaxContextLines(): number {
  return vscode.workspace.getConfiguration('bankLocal').get<number>('maxContextLines', 400);
}

/**
 * Captures the active editor's state into a ChatPayload. Every field but `prompt`
 * is null/empty when no editor is open — never throws. file_content comes from the
 * in-memory buffer (document.getText()), not disk, so unsaved edits are included.
 */
export function buildPayload(prompt: string, maxContextLines: number): ChatPayload {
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

  let file_content: string;
  let truncated = false;
  if (lines.length > maxContextLines) {
    truncated = true;
    if (selectionText) {
      const startLine = Math.max(0, editor.selection.start.line - SELECTION_CONTEXT_LINES);
      const endLine = Math.min(lines.length, editor.selection.end.line + SELECTION_CONTEXT_LINES + 1);
      const prefix = startLine > 0 ? '// ...truncated\n' : '';
      const suffix = endLine < lines.length ? '\n// ...truncated' : '';
      file_content = prefix + lines.slice(startLine, endLine).join('\n') + suffix;
    } else {
      file_content = lines.slice(0, maxContextLines).join('\n') + '\n// ...truncated';
    }
  } else {
    file_content = fullText;
  }

  return { prompt, selection: selectionText, file_path, file_content, language, open_files, truncated };
}

/** Folds a ChatPayload's captured context into the message text sent to the model. */
export function applyContext(payload: ChatPayload): string {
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
  } else if (payload.file_content) {
    lines.push(`File content${payload.truncated ? ' (truncated)' : ''}:`, '```' + lang, payload.file_content, '```');
  }

  return lines.join('\n') + '\n\n' + payload.prompt;
}
