import { basename } from "node:path";

const HIDDEN = "[hidden]";
const WORD = "(?:password|passwd|passphrase|pwd|token|secret|key|credential|credentials)";
const NAME = `(?:[a-z0-9]+[_.-])*(?:api|auth|access|refresh|client|private|deploy|signing|session|secretaccess|awssecretaccess)?${WORD}(?:[_.-][a-z0-9]+)*`;
const option = `--?${NAME}`;
const quotedOption = `(?:"${option}"|'${option}')`;
const flag = new RegExp(`^(?:${option}|bearer)$`, "i");
const assignment = new RegExp(`^(${NAME})(=|:)(.*)$`, "is");
const marker = new RegExp(`(?<![\\w.-])(?:(["'])(?:--?)?${NAME}[=:]|(?:${option}|${quotedOption})(?:\\s+|[=:]\\s*)|["']?${NAME}["']?[ \\t]*[=:]\\s*|bearer\\s+)`, "gi");
const nextMarker = new RegExp(`^(?:(?:${option}|${quotedOption})(?=[=:\\s]|$)|["']${option}[=:]|bearer(?=\\s|$))`, "i");
const value = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'&;|<>()])+/y;
const quotedTail = { '"': /(?:\\[\s\S]|[^"\\])*"/y, "'": /[^']*'/y } as const;
const knownKey = /\b(?:gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{20,}|sk-(?:proj-|ant-)?[a-z0-9_-]{16,}|xox[baprs]-[a-z0-9-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:hf_|glpat-|AIza|npm_)[a-z0-9_-]{16,}|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)(?![a-z0-9_-])/gi;

export function hideRunText(text: string): string {
  // A PEM value spans lines, including ones which have no identifying label of their own.
  const source = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, HIDDEN)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi, `$1${HIDDEN}@`)
    .replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (all, sep: string, name: string) => {
      try {
        const decoded = decodeURIComponent(name);
        return assignment.test(`${decoded}=`) ? `${sep}${name}=${HIDDEN}` : all;
      } catch {
        return all;
      }
    });
  const seek = new RegExp(marker);
  const take = new RegExp(value);
  let clean = "";
  let from = 0;
  for (let match; (match = seek.exec(source));) {
    const start = seek.lastIndex;
    // A named option can be a boolean; another named option must still redact its own value.
    if (/\s$/.test(match[0]) && nextMarker.test(source.slice(start))) continue;
    const quote = match[1];
    let tail = start;
    if (quote === '"' || quote === "'") {
      const closing = quotedTail[quote];
      closing.lastIndex = start;
      tail = closing.test(source) ? closing.lastIndex : source.length;
    }
    take.lastIndex = tail;
    take.exec(source);
    const end = take.lastIndex || tail;
    // Structured prose and an unfinished quote have no safe boundary for resuming display.
    const structured = !quote && (source[start] === "{" || source[start] === "[") && !source.startsWith(HIDDEN, start);
    const stop = structured || /["']/.test(source[end] ?? "") ? source.length : end;
    clean += source.slice(from, start) + HIDDEN + (quote ?? "");
    from = stop;
    seek.lastIndex = stop;
  }
  return (clean + source.slice(from)).replace(knownKey, HIDDEN)
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "\uFFFD");
}

export const isShell = (program: string | undefined) => /^(?:-?bash|sh|dash|zsh|ksh)$/.test(basename(program ?? ""));

export function shellCommandIndex(argv: string[]): number {
  if (!isShell(argv[0])) return -1;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--" || !/^[-+]./.test(arg)) break;
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg)) return i + (argv[i + 1] === "--" ? 2 : 1);
    if (arg === "--rcfile" || arg === "--init-file" || /^[+-][oO]$/.test(arg)) i++;
  }
  return -1;
}

const displayArg = (arg: string): string => arg && !/[\s'"\\;&|<>()]/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;

export function showRunArgv(argv: string[], shorten: (arg: string) => string): string {
  const script = shellCommandIndex(argv);
  let hideNext = false;
  return argv.map((raw, index) => {
    if (index === script) return displayArg(hideRunText(shorten(raw)));
    const wasHidden = hideNext;
    hideNext = flag.test(raw);
    const prefix = raw.match(/^--?/)?.[0] ?? "";
    const assigned = assignment.exec(raw.slice(prefix.length));
    if (assigned) return `${prefix}${assigned[1]}${assigned[2]}${HIDDEN}`;
    if (wasHidden && !hideNext) return HIDDEN;
    return displayArg(hideRunText(shorten(raw)));
  }).join(" ");
}

export function guessRunPurpose(argv: string[]): string | undefined {
  const program = basename(argv[0] ?? "");
  const first = argv[1];
  if (program === "git" && (first === "fetch" || first === "pull" || first === "clone")) return "Download";
  if (/^(npm|pnpm|yarn|bun|cargo|go|dotnet|gradle)$/.test(program)) {
    const job = first === "run" ? argv[2] : first;
    if (job === "test") return "Tests";
    if (job === "build" || job === "compile") return "Build";
    if (job === "lint") return "Lint";
    if (job === "install") return "Install";
  }
  if (/^(pytest|vitest|jest|ctest|rspec)$/.test(program) || program === "node" && first === "--test") return "Tests";
  if (program === "cmake" && first === "--build" || /^(make|ninja|gcc|clang|rustc)$/.test(program)) return "Build";
  if (/^(eslint|shellcheck|ruff)$/.test(program)) return "Lint";
  if (/^(curl|wget)$/.test(program)) return "Download";
  if (/^(ffmpeg|magick)$/.test(program)) return "Render";
}
