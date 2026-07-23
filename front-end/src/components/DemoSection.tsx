import type { RunResult } from '../types';
import { PromptConsole } from './PromptConsole';
import { AgentCard } from './AgentCard';
import { RunSavings } from './RunSavings';
import { MessageSquareCode } from 'lucide-react';

interface DemoSectionProps {
  activeRun: RunResult | null;
  isRunning: boolean;
  onRun: (prompt: string) => void;
}

export function DemoSection({ activeRun, isRunning, onRun }: DemoSectionProps) {
  return (
    <section id="demo" className="mx-auto max-w-6xl px-6 py-16">
      <SectionHeading
        eyebrow="Live Demo"
        title="Run it yourself"
        description="Type a prompt once. Both agents receive it at the same instant — watch how each one gets there."
      />

      <div className="mt-8">
        <PromptConsole onRun={onRun} isRunning={isRunning} />
      </div>

      {activeRun ? (
        <div className="mt-6 flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <AgentCard
              title="Standard Cloud Agent"
              metrics={activeRun.cloud}
              response={activeRun.cloudResponse}
              runId={activeRun.id}
            />
            <AgentCard
              title="Tandem Hybrid"
              metrics={activeRun.hybrid}
              response={activeRun.hybridResponse}
              runId={activeRun.id}
            />
          </div>
          <RunSavings cloud={activeRun.cloud} hybrid={activeRun.hybrid} runId={activeRun.id} />
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 py-16 text-center text-gray-500">
          <MessageSquareCode className="h-7 w-7" />
          <p className="text-sm">Run a prompt above to see both agents side by side.</p>
        </div>
      )}
    </section>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="max-w-2xl">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-hybrid">{eyebrow}</div>
      <h2 className="text-2xl font-bold text-white sm:text-3xl">{title}</h2>
      <p className="mt-2 text-sm text-gray-400 sm:text-base">{description}</p>
    </div>
  );
}
