import { useState } from 'react';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { DemoSection } from './components/DemoSection';
import { Dashboard } from './components/Dashboard';
import { HistoryTable } from './components/HistoryTable';
import { Footer } from './components/Footer';
import { generateRun } from './lib/engine';
import type { RunResult } from './types';

function App() {
  const [runs, setRuns] = useState<RunResult[]>([]);
  const [activeRun, setActiveRun] = useState<RunResult | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  const handleRun = (prompt: string) => {
    const run = generateRun(prompt);
    setActiveRun(run);
    setRuns((prev) => [...prev, run]);
    setIsRunning(true);

    const totalMs = Math.max(run.cloud.latencyMs, run.hybrid.latencyMs) + 200;
    window.setTimeout(() => setIsRunning(false), totalMs);
  };

  return (
    <div className="min-h-svh">
      <Header />
      <main>
        <Hero />
        <DemoSection activeRun={activeRun} isRunning={isRunning} onRun={handleRun} />
        <Dashboard runs={runs} />
        <HistoryTable runs={runs} />
      </main>
      <Footer />
    </div>
  );
}

export default App;
