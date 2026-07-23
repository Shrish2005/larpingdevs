import { Zap } from 'lucide-react';

const NAV_LINKS = [
  { href: '#demo', label: 'Live Demo' },
  { href: '#metrics', label: 'Metrics' },
  { href: '#history', label: 'Session Log' },
];

export function Header() {
  return (
    <header className="sticky top-0 z-50 border-b border-white/5 bg-[#06070a]/80 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
        <a href="#top" className="flex items-center gap-2.5">
          <span className="relative flex h-8 w-8 items-center justify-center">
            <span className="absolute h-5 w-5 rounded-full bg-cloud/70 blur-[2px]" style={{ transform: 'translate(-3px,-2px)' }} />
            <span className="absolute h-5 w-5 rounded-full bg-hybrid/70 blur-[2px]" style={{ transform: 'translate(3px,2px)' }} />
            <Zap className="relative h-4 w-4 text-white" strokeWidth={2.5} />
          </span>
          <span className="text-[17px] font-bold tracking-tight text-white">Tandem</span>
        </a>

        <nav className="hidden items-center gap-1 sm:flex">
          {NAV_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="rounded-full px-3.5 py-1.5 text-sm text-gray-400 transition hover:bg-white/5 hover:text-white"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-gray-300">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-hybrid opacity-75" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-hybrid" />
          </span>
          Live Demo · Mock Data
        </div>
      </div>
    </header>
  );
}
