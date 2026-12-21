import type { PanelComputerResourceReading, PanelComputerResources } from "@infinitary/contracts";
import { type PaceGate, type PaceGateEffect, createPaceGate } from "./line.ts";

export type ComputerSize = { cpu: number; memoryBytes: number };
export type ComputerResources = ComputerSize & {
  cpuUsed: number | null;
  memoryUsedBytes: number | null;
};

export type ComputerReadingStatus = "fresh" | "unknown";
export type MemoryPressure = "normal" | "warning" | "critical";
export type MeterTone = "accent" | "warn" | "danger" | "gap";
export type ComputerDotTone = "accent" | "warn" | "danger" | "offline";
export type ComputerAlertKind = "none" | "warning" | "critical" | "unknown";

export type ComputerEntry = {
  /** Null for the home computer; non-empty string id for a paired work computer. */
  id: string | null;
  label: string;
  /** Fresh CPU and RAM totals for this computer alone; null when unknown or malformed. */
  resources: ComputerResources | null;
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
};

export type ComputerSummary = {
  id: string | null;
  label: string;
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
  cpuPct: number | null;
  ramPct: number | null;
  cpuTone: MeterTone;
  ramTone: MeterTone;
  alert: ComputerAlertKind;
};

export type FleetAlertCounts = {
  total: number;
  warning: number;
  critical: number;
  unknown: number;
  danger: boolean;
  title: string;
};

export type PairedReading = {
  resources: ComputerResources;
  memoryPressure?: MemoryPressure;
};

export type KeptComputer = {
  computerId: string | null;
  dataRevision?: number;
};

export type ResolvedComputerSelection = {
  selected: ComputerEntry | null;
  home: ComputerEntry | null;
  effectiveId: string | null;
  isPaired: boolean;
  homeLabel: string;
};

export type ComputerPacerSnapshot = {
  hasSnapshot: boolean;
  hasPaired: boolean;
  effectiveId: string | null;
  isPaired: boolean;
  homeLabel: string;
  pairedLabel: string | null;
  pairedStatus: ComputerReadingStatus | null;
  pairedUnknownReason?: string;
};

const DEFAULT_HOME_LABEL = "Home computer";
// Deictic host labels would misname the home computer inside a paired computer's window.
const DEICTIC_HOME_LABELS = new Set(["this computer", "this mac", "this pc"]);
const VALID_PRESSURES = new Set<MemoryPressure>(["normal", "warning", "critical"]);

export function isDeicticHomeLabel(label: string): boolean {
  return DEICTIC_HOME_LABELS.has(label.trim().toLowerCase());
}

const round = (n: number) => Math.round(Math.max(0, n) * 100) / 100;

export function sameComputerResources(a: ComputerResources, b: ComputerResources): boolean {
  return a.cpu === b.cpu
    && a.memoryBytes === b.memoryBytes
    && a.cpuUsed === b.cpuUsed
    && a.memoryUsedBytes === b.memoryUsedBytes;
}

export function samePairedReading(a: PairedReading, b: PairedReading): boolean {
  return a.memoryPressure === b.memoryPressure && sameComputerResources(a.resources, b.resources);
}

export function meterTone(percent: number | null | undefined): MeterTone {
  if (percent == null || !Number.isFinite(percent)) return "gap";
  return percent >= 90 ? "danger" : percent >= 75 ? "warn" : "accent";
}

export function smoothMeter(used: number | null | undefined, total: number | null | undefined): { percent: number | null; tone: MeterTone } {
  if (used == null || total == null || !Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return { percent: null, tone: "gap" };
  }
  const percent = Math.max(0, Math.min(100, used / total * 100));
  return { percent, tone: meterTone(percent) };
}

export function summarizeComputer(entry: ComputerEntry): ComputerSummary {
  const cpuMeter = entry.status === "fresh" && entry.resources
    ? smoothMeter(entry.resources.cpuUsed, entry.resources.cpu)
    : { percent: null, tone: "gap" as MeterTone };
  const ramMeter = entry.status === "fresh" && entry.resources
    ? smoothMeter(entry.resources.memoryUsedBytes, entry.resources.memoryBytes)
    : { percent: null, tone: "gap" as MeterTone };
  const alert: ComputerAlertKind = entry.status === "unknown"
    ? "unknown"
    : entry.memoryPressure === "critical"
      ? "critical"
      : entry.memoryPressure === "warning"
        ? "warning"
        : "none";
  return {
    id: entry.id,
    label: entry.label,
    status: entry.status,
    ...(entry.unknownReason !== undefined ? { unknownReason: entry.unknownReason } : {}),
    ...(entry.memoryPressure !== undefined ? { memoryPressure: entry.memoryPressure } : {}),
    cpuPct: cpuMeter.percent === null ? null : Math.round(cpuMeter.percent),
    ramPct: ramMeter.percent === null ? null : Math.round(ramMeter.percent),
    cpuTone: cpuMeter.tone,
    ramTone: ramMeter.tone,
    alert,
  };
}

export function computerDotTone(computer: ComputerSummary): ComputerDotTone {
  if (computer.status === "unknown") return "offline";
  if (computer.memoryPressure === "critical" || computer.cpuTone === "danger" || computer.ramTone === "danger") {
    return "danger";
  }
  if (computer.memoryPressure === "warning" || computer.cpuTone === "warn" || computer.ramTone === "warn") {
    return "warn";
  }
  return "accent";
}

export function fleetAlertCounts(
  computers: readonly ComputerSummary[],
  excludeId?: string | null,
): FleetAlertCounts {
  let warning = 0;
  let critical = 0;
  let unknown = 0;
  const parts: string[] = [];
  for (const computer of computers) {
    if (excludeId !== undefined && computer.id === excludeId) continue;
    if (computer.alert === "none") continue;
    if (computer.alert === "unknown") {
      unknown++;
      parts.push(`${computer.label}: ${unknownReadingLabel(computer.unknownReason)}`);
    } else if (computer.alert === "critical") {
      critical++;
      parts.push(`${computer.label}: Memory pressure: critical`);
    } else {
      warning++;
      parts.push(`${computer.label}: Memory pressure: warning`);
    }
  }
  return {
    total: warning + critical + unknown,
    warning,
    critical,
    unknown,
    danger: critical > 0,
    title: parts.join("; "),
  };
}

export function filterComputers(computers: readonly ComputerSummary[], query: string): ComputerSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...computers];
  return computers.filter((computer) => computer.label.toLowerCase().includes(needle));
}

export function sameComputerSummary(a: ComputerSummary, b: ComputerSummary): boolean {
  return a.id === b.id
    && a.label === b.label
    && a.status === b.status
    && a.unknownReason === b.unknownReason
    && a.memoryPressure === b.memoryPressure
    && a.cpuPct === b.cpuPct
    && a.ramPct === b.ramPct
    && a.cpuTone === b.cpuTone
    && a.ramTone === b.ramTone
    && a.alert === b.alert;
}

export function sameComputerSummaryList(a: readonly ComputerSummary[], b: readonly ComputerSummary[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameComputerSummary(a[i], b[i])) return false;
  }
  return true;
}

/** Structural or status fields whose transitions bypass fleet metric pacing so alerts and membership appear immediately. */
export function sameFleetStructure(a: readonly ComputerSummary[], b: readonly ComputerSummary[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id
      || a[i].label !== b[i].label
      || a[i].status !== b[i].status
      || a[i].unknownReason !== b[i].unknownReason
      || a[i].memoryPressure !== b[i].memoryPressure
      || a[i].alert !== b[i].alert) {
      return false;
    }
  }
  return true;
}

export function samePacerSnapshot(a: ComputerPacerSnapshot, b: ComputerPacerSnapshot): boolean {
  return a.hasSnapshot === b.hasSnapshot
    && a.hasPaired === b.hasPaired
    && a.effectiveId === b.effectiveId
    && a.isPaired === b.isPaired
    && a.homeLabel === b.homeLabel
    && a.pairedLabel === b.pairedLabel
    && a.pairedStatus === b.pairedStatus
    && a.pairedUnknownReason === b.pairedUnknownReason;
}

function normalizeId(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseComputerReading(reading: PanelComputerResourceReading | null | undefined): {
  resources: ComputerResources | null;
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
} {
  if (!reading || typeof reading !== "object") {
    return { resources: null, status: "unknown", unknownReason: "unavailable" };
  }
  if (reading.status !== "fresh") {
    const reason = "reason" in reading && typeof reading.reason === "string" && reading.reason.trim()
      ? reading.reason.trim()
      : "unavailable";
    return { resources: null, status: "unknown", unknownReason: reason };
  }
  const observation = reading.observation;
  const cpu = observation?.cpu?.logicalCpus;
  const idle = observation?.cpu?.idleFraction;
  const memoryBytes = observation?.memory?.totalBytes;
  if (!Number.isFinite(cpu) || cpu <= 0 || !Number.isFinite(memoryBytes) || memoryBytes <= 0) {
    return { resources: null, status: "unknown", unknownReason: "invalid" };
  }
  const cpuUsed = Number.isFinite(idle) && idle >= 0 && idle <= 1
    ? round(Math.max(0, Math.min(cpu, cpu * (1 - idle))))
    : null;
  const rawMem = reading.memoryUsedBytes;
  const memoryUsedBytes = typeof rawMem === "number" && Number.isFinite(rawMem) && rawMem >= 0 && rawMem <= memoryBytes
    ? rawMem
    : null;
  const rawPressure = observation?.memory?.memoryPressure;
  const memoryPressure = typeof rawPressure === "string" && VALID_PRESSURES.has(rawPressure as MemoryPressure)
    ? rawPressure as MemoryPressure
    : undefined;
  return {
    resources: { cpu, memoryBytes, cpuUsed, memoryUsedBytes },
    status: "fresh",
    memoryPressure,
  };
}

/**
 * Parses `computers.resources` with the home computer (`computerId === null`) first and paired work computers
 * following in host order, deduplicated by id. Malformed entries are ignored so one bad item never hides others.
 */
export function parseComputers(value: PanelComputerResources | null | undefined): ComputerEntry[] {
  const rawList = value?.computers;
  if (!Array.isArray(rawList)) return [];
  let home: ComputerEntry | null = null;
  const paired: ComputerEntry[] = [];
  const seenPaired = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const id = normalizeId((item as { computerId?: unknown }).computerId);
    if (id === undefined) continue;
    if (id === null) {
      if (home !== null) continue;
    } else {
      if (seenPaired.has(id)) continue;
      seenPaired.add(id);
    }
    const rawLabel = (item as { label?: unknown }).label;
    const trimmed = typeof rawLabel === "string" ? rawLabel.trim() : "";
    const label = id === null
      ? (trimmed && !isDeicticHomeLabel(trimmed) ? trimmed : DEFAULT_HOME_LABEL)
      : (trimmed || id);
    const parsed = parseComputerReading((item as { reading?: PanelComputerResourceReading }).reading);
    const entry: ComputerEntry = { id, label, ...parsed };
    if (id === null) home = entry;
    else paired.push(entry);
  }
  return home ? [home, ...paired] : paired;
}

export function homeComputerResources(value: PanelComputerResources | null | undefined): ComputerResources | null {
  const home = parseComputers(value).find((computer) => computer.id === null);
  return home?.resources ?? null;
}

export function homeComputerSize(value: PanelComputerResources | null | undefined): ComputerSize | null {
  const resources = homeComputerResources(value);
  return resources ? { cpu: resources.cpu, memoryBytes: resources.memoryBytes } : null;
}

export function hasPairedComputers(computers: readonly { id: string | null }[]): boolean {
  return computers.some((computer) => computer.id !== null);
}

/**
 * Resolves a window's computer selection against the current computer list.
 * Home (`null`) always binds strictly to the `computerId === null` entry. Selecting a paired computer
 * returns that paired entry alone (with `resources: null` when unknown, never substituting home's reading),
 * and falls back to home only when that paired computer is absent from `computers`.
 */
export function resolveSelectedComputer(
  computers: readonly ComputerEntry[],
  pickedId: string | null,
): ResolvedComputerSelection {
  const home = computers.find((computer) => computer.id === null) ?? null;
  const homeLabel = home?.label ?? DEFAULT_HOME_LABEL;
  const target = normalizeId(pickedId);
  if (target !== null && target !== undefined) {
    const matched = computers.find((computer) => computer.id === target) ?? null;
    if (matched) {
      return { selected: matched, home, effectiveId: matched.id, isPaired: true, homeLabel };
    }
  }
  return { selected: home, home, effectiveId: null, isPaired: false, homeLabel };
}

export function unknownReadingLabel(reason?: string): string {
  switch (reason) {
    case "out-of-reach": return "Out of reach";
    case "stale": return "Readings are stale";
    case "timeout": return "Timed out";
    case "unsupported": return "Readings unsupported";
    case "missing": return "No reading yet";
    case "invalid": return "Readings unreadable";
    default: return "Readings unavailable";
  }
}

export function parseKeptComputer(value: unknown): KeptComputer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!("computerId" in record)) return null;
  const computerId = normalizeId(record.computerId);
  if (computerId === undefined) return null;
  if ("dataRevision" in record && record.dataRevision !== undefined) {
    const rev = record.dataRevision;
    if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return null;
    return { computerId, dataRevision: rev };
  }
  return { computerId };
}

export function formatKeptComputer(computerId: string | null, dataRevision?: number): KeptComputer {
  const normalized = normalizeId(computerId);
  const safeId = normalized === undefined ? null : normalized;
  if (typeof dataRevision === "number" && Number.isInteger(dataRevision) && dataRevision >= 0) {
    return { computerId: safeId, dataRevision };
  }
  return { computerId: safeId };
}

function pairedReadingOf(entry: ComputerEntry | null): PairedReading | null {
  if (!entry || entry.id === null || entry.status !== "fresh" || !entry.resources) return null;
  return entry.memoryPressure !== undefined
    ? { resources: entry.resources, memoryPressure: entry.memoryPressure }
    : { resources: entry.resources };
}

export type ComputerPacer = {
  receive: (payload: PanelComputerResources | null | undefined, now: number) => {
    home: PaceGateEffect<ComputerResources>;
    paired: PaceGateEffect<PairedReading>;
    fleet: PaceGateEffect<ComputerSummary[]>;
    snapshot: ComputerPacerSnapshot;
  };
  select: (nextId: string | null, now: number) => {
    home: PaceGateEffect<ComputerResources>;
    paired: PaceGateEffect<PairedReading>;
    snapshot: ComputerPacerSnapshot;
  };
  flushHome: (now: number) => PaceGateEffect<ComputerResources>;
  flushPaired: (now: number) => PaceGateEffect<PairedReading>;
  flushFleet: (now: number) => PaceGateEffect<ComputerSummary[]>;
  flushFleetNow: (now: number) => PaceGateEffect<ComputerSummary[]>;
  setInterval: (nextMs: number, now: number) => {
    home: PaceGateEffect<ComputerResources>;
    paired: PaceGateEffect<PairedReading>;
    fleet: PaceGateEffect<ComputerSummary[]>;
  };
  setHomeSynced: (synced: boolean, now: number) => PaceGateEffect<ComputerResources>;
  snapshot: () => ComputerPacerSnapshot;
};

/**
 * Coordinates three independent pace gates over one `computers.resources` stream: home resources stay on the
 * home queue's paced/synced cadence, an active paired computer runs on its own standalone pace gate while switches
 * show the newly selected computer's latest reading immediately, and fleet summaries pace routine CPU/RAM
 * percentage ticks to `intervalMs` while flushing structural/status transitions and dropdown opens immediately.
 */
export function createComputerPacer(options: {
  intervalMs: number;
  homeSynced?: boolean;
  initialSelectedId?: string | null;
}): ComputerPacer {
  let intervalMs = options.intervalMs;
  let homeSynced = !!options.homeSynced;
  let selectedId: string | null = normalizeId(options.initialSelectedId ?? null) ?? null;
  let hasSnapshot = false;
  let entries: ComputerEntry[] = [];
  let latestSummaries: ComputerSummary[] = [];
  let activePairedId: string | null = null;
  let homeGate: PaceGate<ComputerResources> = createPaceGate({
    intervalMs,
    same: sameComputerResources,
    synced: homeSynced,
  });
  let pairedGate: PaceGate<PairedReading> = createPaceGate({
    intervalMs,
    same: samePairedReading,
    synced: false,
  });
  let fleetGate: PaceGate<ComputerSummary[]> = createPaceGate({
    intervalMs,
    same: sameComputerSummaryList,
    synced: false,
  });

  const buildSnapshot = (resolved: ResolvedComputerSelection): ComputerPacerSnapshot => ({
    hasSnapshot,
    hasPaired: hasPairedComputers(entries),
    effectiveId: resolved.effectiveId,
    isPaired: resolved.isPaired,
    homeLabel: resolved.homeLabel,
    pairedLabel: resolved.isPaired ? resolved.selected!.label : null,
    pairedStatus: resolved.isPaired ? resolved.selected!.status : null,
    pairedUnknownReason: resolved.isPaired ? resolved.selected!.unknownReason : undefined,
  });

  const resetPairedGate = (entry: ComputerEntry | null, now: number): PaceGateEffect<PairedReading> => {
    pairedGate = createPaceGate({ intervalMs, same: samePairedReading, synced: false });
    const reading = pairedReadingOf(entry);
    if (!reading) return { kind: "emit", value: null };
    return pairedGate.receive(reading, now);
  };

  const resetFleetGate = (summaries: ComputerSummary[], now: number): PaceGateEffect<ComputerSummary[]> => {
    fleetGate = createPaceGate({ intervalMs, same: sameComputerSummaryList, synced: false });
    return fleetGate.receive(summaries, now);
  };

  return {
    receive(payload, now) {
      hasSnapshot = true;
      entries = parseComputers(payload);
      latestSummaries = entries.map(summarizeComputer);
      const shownFleet = fleetGate.shown();
      const fleetVisible = hasPairedComputers(latestSummaries);
      const wasFleetVisible = shownFleet !== null && hasPairedComputers(shownFleet);
      // Skip routine fleet emissions when no paired computer is present so single-computer setups never add extra renders.
      const fleet: PaceGateEffect<ComputerSummary[]> = !fleetVisible && !wasFleetVisible
        ? (fleetGate = createPaceGate({ intervalMs, same: sameComputerSummaryList, synced: false }), { kind: "cancel" })
        : shownFleet === null || !sameFleetStructure(shownFleet, latestSummaries)
          ? resetFleetGate(latestSummaries, now)
          : fleetGate.receive(latestSummaries, now);
      const resolved = resolveSelectedComputer(entries, selectedId);
      const home = homeGate.receive(resolved.home?.resources ?? null, now);
      const nextPairedId = resolved.isPaired ? resolved.effectiveId : null;
      let paired: PaceGateEffect<PairedReading>;
      if (nextPairedId !== activePairedId) {
        activePairedId = nextPairedId;
        paired = nextPairedId === null
          ? (pairedGate = createPaceGate({ intervalMs, same: samePairedReading, synced: false }), { kind: "emit", value: null })
          : resetPairedGate(resolved.selected, now);
      } else if (nextPairedId !== null) {
        paired = pairedGate.receive(pairedReadingOf(resolved.selected), now);
      } else {
        paired = { kind: "none" };
      }
      return { home, paired, fleet, snapshot: buildSnapshot(resolved) };
    },

    select(nextId, now) {
      const normalized = normalizeId(nextId);
      selectedId = normalized === undefined ? null : normalized;
      const resolved = resolveSelectedComputer(entries, selectedId);
      const nextPairedId = resolved.isPaired ? resolved.effectiveId : null;
      if (nextPairedId === activePairedId) {
        return { home: { kind: "none" }, paired: { kind: "none" }, snapshot: buildSnapshot(resolved) };
      }
      activePairedId = nextPairedId;
      if (nextPairedId !== null) {
        return {
          home: { kind: "none" },
          paired: resetPairedGate(resolved.selected, now),
          snapshot: buildSnapshot(resolved),
        };
      }
      // Returning from a paired computer to home immediately displays home's latest reading.
      pairedGate = createPaceGate({ intervalMs, same: samePairedReading, synced: false });
      homeGate = createPaceGate({ intervalMs, same: sameComputerResources, synced: homeSynced });
      const homeResources = resolved.home?.resources ?? null;
      const home: PaceGateEffect<ComputerResources> = homeResources
        ? homeGate.receive(homeResources, now)
        : { kind: "emit", value: null };
      return { home, paired: { kind: "emit", value: null }, snapshot: buildSnapshot(resolved) };
    },

    flushHome(now) {
      return homeGate.flush(now);
    },

    flushPaired(now) {
      return activePairedId !== null ? pairedGate.flush(now) : { kind: "none" };
    },

    flushFleet(now) {
      return fleetGate.flush(now);
    },

    flushFleetNow(now) {
      if (!hasSnapshot || !hasPairedComputers(latestSummaries)) return { kind: "none" };
      const shownFleet = fleetGate.shown();
      if (shownFleet !== null && sameComputerSummaryList(shownFleet, latestSummaries)) return { kind: "none" };
      return resetFleetGate(latestSummaries, now);
    },

    setInterval(nextMs, now) {
      intervalMs = nextMs;
      return {
        home: homeGate.setInterval(nextMs, now),
        paired: activePairedId !== null ? pairedGate.setInterval(nextMs, now) : { kind: "none" },
        fleet: fleetGate.setInterval(nextMs, now),
      };
    },

    setHomeSynced(nextSynced, now) {
      homeSynced = nextSynced;
      return homeGate.setSynced(nextSynced, now);
    },

    snapshot() {
      return buildSnapshot(resolveSelectedComputer(entries, selectedId));
    },
  };
}
