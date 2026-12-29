export type RunText = { command?: string; folder?: string; purpose?: string; guessed?: true };
export type RunTextReading = { id: string; taskId: string; joined: number; state: "waiting" | "running"; text: RunText };
export const RUN_TEXT_LIMIT = 32;
type RunTextKey = Omit<RunTextReading, "text" | "id"> & { id?: string };
export const runTextKey = ({ id, taskId, joined, state }: RunTextKey) => JSON.stringify([id, taskId, joined, state]);
export const runTextLifetime = ({ id, taskId, joined }: Omit<RunTextKey, "state">) => JSON.stringify([id, taskId, joined]);
export type RunTextFields = { command: boolean; purpose: boolean };

export type RunTextMode = "off" | "hover" | "rows";
export type RunTextScope = "rows" | "hover";
export const HOVER_READ_DELAY_MS = 150;

export const RUN_TEXT_MODES: { id: RunTextMode; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "hover", label: "On hover" },
  { id: "rows", label: "Rows and hover" },
];

export function parseRunTextMode(value: unknown): RunTextMode {
  if (value === true) return "rows";
  if (value === "off" || value === "hover" || value === "rows") return value;
  return "off";
}

export function runTextModeRank(mode: RunTextMode): number {
  return mode === "rows" ? 2 : mode === "hover" ? 1 : 0;
}

export function allowsRunText(mode: RunTextMode, scope: RunTextScope): boolean {
  return scope === "rows" ? mode === "rows" : mode !== "off";
}

export const RUN_TEXT_OPTIONS = {
  showPurpose: { label: "Run purpose", hint: "What a run is for" },
  showCommand: { label: "Run command", hint: "The program and its arguments" },
} as const;

export type RunTextOption = keyof typeof RUN_TEXT_OPTIONS;

export function isRunTextOption(key: string): key is RunTextOption {
  return key === "showPurpose" || key === "showCommand";
}
