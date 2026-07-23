import { useState } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { EXAMPLE_PROMPTS } from '../data/examplePrompts';

interface PromptConsoleProps {
  onRun: (prompt: string) => void;
  isRunning: boolean;
}

export function PromptConsole({ onRun, isRunning }: PromptConsoleProps) {
  const [value, setValue] = useState('');

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed || isRunning) return;
    onRun(trimmed);
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-gray-500">
            <Sparkles className="h-3 w-3" />
            One prompt, two agents
          </label>
          <textarea
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder="Ask something a coding assistant would handle…"
            className="w-full resize-none rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-gray-100 placeholder:text-gray-600 focus:border-cloud/40 focus:outline-none"
          />
        </div>
        <button
          onClick={submit}
          disabled={isRunning || !value.trim()}
          className="flex h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cloud to-hybrid px-5 text-sm font-semibold text-black transition disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isRunning ? 'Running…' : 'Run comparison'}
          {!isRunning && <ArrowRight className="h-4 w-4" />}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {EXAMPLE_PROMPTS.map((p) => (
          <button
            key={p}
            onClick={() => setValue(p)}
            disabled={isRunning}
            className="rounded-full border border-white/10 px-3 py-1 text-xs text-gray-400 transition hover:border-white/20 hover:text-gray-200 disabled:opacity-40"
          >
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}
