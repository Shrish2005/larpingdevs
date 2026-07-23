import { motion } from 'framer-motion';
import { ArrowDown } from 'lucide-react';

export function Hero() {
  return (
    <section id="top" className="relative overflow-hidden px-6 pt-16 pb-20 text-center sm:pt-24 sm:pb-28">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute left-1/2 top-0 h-[500px] w-[900px] -translate-x-1/2 rounded-full bg-cloud/10 blur-[120px]" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="mx-auto mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs font-medium text-gray-300"
      >
        <span className="text-cloud">Cloud plans.</span>
        <span className="text-gray-600">→</span>
        <span className="text-hybrid">Local executes.</span>
      </motion.div>

      <motion.h1
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.05 }}
        className="mx-auto max-w-3xl text-4xl font-extrabold tracking-tight text-white sm:text-6xl"
      >
        Same answer. <span className="bg-gradient-to-r from-cloud to-hybrid bg-clip-text text-transparent">A fraction of the cost.</span>
      </motion.h1>

      <motion.p
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.1 }}
        className="mx-auto mt-5 max-w-xl text-base text-gray-400 sm:text-lg"
      >
        Tandem sends a frontier model just enough context to plan, then hands the
        heavy lifting to a local model on your machine. Run one prompt below and
        watch the tokens, dollars, and time tick down in real time.
      </motion.p>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.6, delay: 0.3 }}
        className="mt-10 flex flex-col items-center gap-2 text-gray-500"
      >
        <a href="#demo" className="flex flex-col items-center gap-1 text-xs uppercase tracking-wider hover:text-gray-300">
          Try it
          <ArrowDown className="h-4 w-4 animate-bounce" />
        </a>
      </motion.div>
    </section>
  );
}
