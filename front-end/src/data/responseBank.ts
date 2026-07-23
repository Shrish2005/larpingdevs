interface CannedResponse {
  match: string[];
  response: string;
}

const CANNED: CannedResponse[] = [
  {
    match: ['debounce', 'search input'],
    response: `Here's a debounced search hook:

\`\`\`tsx
function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
\`\`\`

Use it in your search component by passing the raw input value in, and only fire
the network request off the debounced output. This avoids a request per
keystroke while keeping the input itself perfectly responsive.`,
  },
  {
    match: ['regex', 'password'],
    response: `That pattern enforces a minimum-strength password:

- \`(?=.*[A-Z])\` — requires at least one uppercase letter
- \`(?=.*\\d)\` — requires at least one digit
- \`.{8,}\` — requires 8 or more characters total

All three are lookaheads plus a length check, so they can appear anywhere in
the string in any order. It does **not** require a symbol or lowercase letter —
add \`(?=.*[a-z])\` or \`(?=.*[^A-Za-z0-9])\` if you want those enforced too.`,
  },
  {
    match: ['reduce', 'loop'],
    response: `Refactored to use \`Array.reduce\`:

\`\`\`ts
const totals = orders.reduce((acc, order) => {
  acc.count += 1;
  acc.revenue += order.amount;
  return acc;
}, { count: 0, revenue: 0 });
\`\`\`

This collapses the accumulator variables and the manual loop into a single
expression. It's a direct swap — same output, same complexity, just fewer
mutable bindings floating around the function.`,
  },
  {
    match: ['fizzbuzz', 'unit test'],
    response: `Unit tests for a fizzbuzz function using Vitest:

\`\`\`ts
describe('fizzbuzz', () => {
  it('returns Fizz on multiples of 3', () => {
    expect(fizzbuzz(3)).toBe('Fizz');
  });
  it('returns Buzz on multiples of 5', () => {
    expect(fizzbuzz(5)).toBe('Buzz');
  });
  it('returns FizzBuzz on multiples of both', () => {
    expect(fizzbuzz(15)).toBe('FizzBuzz');
  });
  it('returns the number otherwise', () => {
    expect(fizzbuzz(7)).toBe('7');
  });
});
\`\`\`

Covers the three special cases plus the default path, which is the full
branch coverage for this function.`,
  },
  {
    match: ['fetch', 'error handling'],
    response: `Adding error handling to the fetch call:

\`\`\`ts
async function getUser(id: string) {
  const res = await fetch(\`/api/users/\${id}\`);
  if (!res.ok) {
    throw new Error(\`Request failed: \${res.status} \${res.statusText}\`);
  }
  return res.json() as Promise<User>;
}
\`\`\`

\`fetch\` only rejects on network failure, not on 4xx/5xx responses, so the
explicit \`res.ok\` check is what surfaces server errors to the caller instead
of silently returning a broken payload.`,
  },
];

const FALLBACK_TEMPLATES = [
  (p: string) => `Looking at "${p}" — here's a focused approach:

1. Identify the core operation being requested and isolate it in its own function.
2. Handle the obvious edge cases first (empty input, null, boundary values).
3. Keep the implementation small enough to unit test in isolation.

\`\`\`ts
function solve(input: unknown) {
  // implementation tailored to the request above
  if (input == null) return null;
  return input;
}
\`\`\`

That structure keeps the change reviewable and easy to extend later.`,
  (p: string) => `For "${p}", the cleanest path is:

- Break the problem into a pure function with no side effects.
- Push I/O (network, DOM, storage) to the edges of that function.
- Add a guard clause for the failure mode you're most worried about.

\`\`\`ts
export function run(x: number) {
  if (!Number.isFinite(x)) throw new Error('expected a finite number');
  return x * 2;
}
\`\`\`

This keeps the logic testable and the failure mode explicit rather than
silent.`,
];

function normalize(text: string): string {
  return text.toLowerCase();
}

export function getResponseForPrompt(prompt: string): string {
  const normalized = normalize(prompt);
  const canned = CANNED.find((c) => c.match.every((m) => normalized.includes(m)));
  if (canned) return canned.response;

  const partial = CANNED.find((c) => c.match.some((m) => normalized.includes(m)));
  if (partial) return partial.response;

  const idx = Math.abs(hashString(prompt)) % FALLBACK_TEMPLATES.length;
  return FALLBACK_TEMPLATES[idx](prompt.trim() || 'your request');
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return h;
}
