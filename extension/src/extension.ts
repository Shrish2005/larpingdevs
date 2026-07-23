import * as vscode from 'vscode';
import { loadModelsConfig, resolveRole, ModelsConfig } from './router';
import { streamChat, checkVersion, ChatMessage } from './ollamaClient';
import { BankLocalViewProvider } from './webviewProvider';

const SYSTEM_PROMPTS: Record<'general' | 'code', string> = {
  general:
    'You are a helpful assistant for bank staff. Answer clearly and concisely. ' +
    'Do not fabricate figures, policies, or regulations; say when you are unsure.',
  code:
    'You are a coding agent operating inside VS Code. Produce correct, minimal, ' +
    'directly-applicable code changes. Prefer concrete diffs/snippets over prose.',
};

function historyToMessages(context: vscode.ChatContext, role: 'general' | 'code'): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM_PROMPTS[role] }];
  for (const turn of context.history) {
    if (turn instanceof vscode.ChatRequestTurn) {
      messages.push({ role: 'user', content: turn.prompt });
    } else if (turn instanceof vscode.ChatResponseTurn) {
      const text = turn.response
        .map((part) => (part instanceof vscode.ChatResponseMarkdownPart ? part.value.value : ''))
        .join('');
      if (text) {
        messages.push({ role: 'assistant', content: text });
      }
    }
  }
  return messages;
}

const CODE_BLOCK_RE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/g;

/** Returns the single fenced code block's contents, or undefined if there isn't exactly one. */
function extractSoleCodeBlock(markdown: string): string | undefined {
  const matches = [...markdown.matchAll(CODE_BLOCK_RE)];
  if (matches.length !== 1) {
    return undefined;
  }
  return matches[0][1].replace(/\n$/, '');
}

function makeHandler(config: ModelsConfig, role: 'general' | 'code'): vscode.ChatRequestHandler {
  return async (request, context, stream, token) => {
    let roleConfig;
    try {
      roleConfig = resolveRole(config, role);
    } catch (err) {
      stream.markdown(`⚠️ ${String(err instanceof Error ? err.message : err)}`);
      return;
    }

    const messages = historyToMessages(context, role);
    messages.push({ role: 'user', content: request.prompt });

    const abortController = new AbortController();
    token.onCancellationRequested(() => abortController.abort());

    let fullResponse = '';
    try {
      for await (const delta of streamChat(config.endpoint, roleConfig.model, messages, abortController.signal)) {
        fullResponse += delta;
        stream.markdown(delta);
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        return;
      }
      stream.markdown(
        `⚠️ Local model request failed: ${String(err instanceof Error ? err.message : err)}\n\n` +
          `Make sure Ollama is running and \`${roleConfig.model}\` has been pulled ` +
          '(see scripts/setup-local-models.sh).'
      );
      return;
    }

    const code = extractSoleCodeBlock(fullResponse);
    if (code) {
      stream.button({
        command: 'bankLocal.applyCodeBlock',
        title: 'Apply to active editor',
        arguments: [code],
      });
    }
  };
}

export function activate(context: vscode.ExtensionContext): void {
  const config = loadModelsConfig();

  const viewProvider = new BankLocalViewProvider(context.extensionUri);
  const view = vscode.window.registerWebviewViewProvider(BankLocalViewProvider.viewType, viewProvider);

  const general = vscode.chat.createChatParticipant('bankLocal.general', makeHandler(config, 'general'));
  const code = vscode.chat.createChatParticipant('bankLocal.code', makeHandler(config, 'code'));

  const checkCommand = vscode.commands.registerCommand('bankLocal.checkModels', async () => {
    try {
      const version = await checkVersion(config.endpoint);
      const roleSummary = Object.entries(config.roles)
        .map(([roleName, roleConfig]) => `${roleName} -> ${roleConfig.model}`)
        .join(', ');
      vscode.window.showInformationMessage(
        `Ollama ${version} reachable at ${config.endpoint}. Roles: ${roleSummary}`
      );
    } catch (err) {
      vscode.window.showErrorMessage(
        `Cannot reach Ollama at ${config.endpoint}: ${String(err instanceof Error ? err.message : err)}. ` +
          'Run scripts/setup-local-models.sh.'
      );
    }
  });

  const applyCommand = vscode.commands.registerCommand('bankLocal.applyCodeBlock', async (code: string) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('No active editor to apply the code to.');
      return;
    }
    const document = editor.document;
    const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, fullRange, code);
    await vscode.workspace.applyEdit(edit);
  });

  context.subscriptions.push(view, general, code, checkCommand, applyCommand);
}

export function deactivate(): void {}
