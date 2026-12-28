import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty, useMinute } from "@infinitary/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { BlockView } from "../blocks.tsx";
import { ComputerPicker } from "../computer-picker.tsx";
import { FocusBoxView } from "../focus-box.tsx";
import { type Ended } from "../line.ts";
import { useOverlayHeight } from "../menu-popover.tsx";
import { PairedQueueView, PairedTotals } from "../paired-view.tsx";
import { HISTORY_SETTING, QueueHistoryView, useHistorySetting } from "../queue-history-view.tsx";
import styles from "../queue.css";
import { StoppedNotice, StoppedTotals } from "../stopped-view.tsx";
import { SurfaceDisplayEditor, TotalBars } from "../usage-views.tsx";
import {
  useDisplaySettings,
  useFinishedList,
  useFinishedView,
  useFocus,
  useLine,
  usePickedCardComputer,
  useReadOnEnable,
  useReadingsSupported,
  useRunSections,
  useStopped,
  useSurfaceReadings,
  useSurfaceVisible,
  useTasks,
  useViewSetting,
} from "../use-line.ts";
import { SEND_EVERY_MS, USE_WINDOW_MS, isLastSaved, mayMissRuns } from "../paired.ts";
import { usePairedLines } from "../use-paired.ts";
import {
  CARD_ID,
  CARD_TITLE,
  DEFAULT_SURFACE_DISPLAY,
  INCOMPLETE,
  PAIRED_CARD_TITLE,
  READING,
  type SurfaceName,
  UNREADABLE,
  VIEW_KEY,
  VIEW_OPTIONS,
  type ViewSetting,
  WHERE_OPTIONS,
  activeViewFor,
  copySurfaceDisplay,
  isOld,
  layersTotals,
  queueCountLabel,
  queueNoteLabel,
  saveSurfaceDisplay,
  staleLabel,
} from "../words.ts";
import { taskRequests } from "./requests.ts";

const NO_FINISHED: Ended[] = [];
const NO_ASKS: ReturnType<typeof taskRequests> = new Map();

export default function LineCard({ store, invoke, reads, point, view, card, cards }: PanelProps) {
  const line = useLine({ store, invoke });
  const now = useMinute();
  const stoppedAt = useStopped({ store, invoke }, line, now);
  const stopped = stoppedAt !== undefined;
  // While stopped, the saved runs are old and most have ended, so nothing below may count or draw them.
  const home = useRunSections(stopped ? null : line);
  const viewSetting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const display = displaySettings.list;
  const historyEnabled = useHistorySetting(store);
  const finishedList = useFinishedList(store, display.showFinished);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  const mode = activeViewFor(viewSetting, "list");
  const unreadable = !stopped && !!line && "unreadable" in line;
  const incomplete = !stopped && !!line && "incomplete" in line;

  const cardRoot = useRef<HTMLDivElement>(null);
  const [pickedComputerId, selectComputer] = usePickedCardComputer(card);
  // Readings are asked for while the card can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { pageShown, seen, near } = useSurfaceVisible(cardRoot);
  const { paceMs, liveUsage, computer, resourceSync, computers } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && home.live.length > 0 && seen,
    computerActive: true,
    selectedComputerId: pickedComputerId,
  });
  const supported = useReadingsSupported(invoke, liveUsage);

  useEffect(() => {
    if (computers.hasSnapshot && pickedComputerId !== null && !computers.list.some((c) => c.id === pickedComputerId)) {
      selectComputer(null);
    }
  }, [computers.hasSnapshot, computers.list, pickedComputerId, selectComputer]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const lines = usePairedLines({
    invoke, store, selectedId: computers.effectiveId, menuOpen: pickerOpen, hasPaired: computers.hasPaired, native: computers.native, paceMs,
  });
  const paired = computers.isPaired ? computers.paired : null;
  // From here on, `runs` are those of the computer this card shows.
  const runs = paired ? lines.runs : home.runs;
  const finished = useFinishedView(paired ? (display.showFinished ? lines.finished : undefined) : finishedList, display.finishedWindow, now);
  const tasks = useTasks(reads, runs, finished?.runs);
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finished?.runs ?? NO_FINISHED, saveLastViewed: false });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  const pickComputer = (id: string | null) => {
    selectComputer(id);
    // The title names this computer only while its own queue shows. Without data the card keeps its pick.
    if ((id === null) !== (computers.effectiveId === null)) {
      void cards.emit({ id: CARD_ID, view: "line", title: id === null ? CARD_TITLE : PAIRED_CARD_TITLE, width: "wide" });
    }
  };
  const registerPicker = useOverlayHeight(cardRoot, pickerOpen);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [editSurface, setEditSurface] = useState<SurfaceName>("list");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const saveView = async (next: ViewSetting) => {
    if (saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await store.set(VIEW_KEY, next);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const saveDisplay = async (write: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await write();
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  // A run on another computer cannot be asked to start from here.
  const asks = useMemo(() => paired ? NO_ASKS : taskRequests(tasks.values(), runs), [paired, tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);
  const stale = line && !stopped && !paired ? staleLabel(line.at, now) : undefined;
  const usageByRun = liveUsage?.runs ?? {};
  const homeTotals = stopped && display.showTotalBars ? (
    <StoppedTotals computer={computer} computerLabel={computers.hasPaired ? computers.homeLabel : undefined} />
  ) : !unreadable && home.runs.length > 0 && display.showTotalBars ? (
    <TotalBars
      scope={display.totalScope}
      visible={display.showTotalBars}
      computer={computer}
      runs={home.live}
      usageByRunId={usageByRun}
      layered={display.totalScope === "computer" && layersTotals(mode, display, home.waiting.length, pageShown && near)}
      computerLabel={computers.hasPaired ? computers.homeLabel : undefined}
    />
  ) : null;
  const shownTotals = paired ? <PairedTotals paired={paired} /> : homeTotals;
  const queueCounts = lines.configured ? (id: string | null) => id !== null
    ? queueCountLabel(lines.countOf(id))
    : stopped ? "stopped" : unreadable ? "queue unreadable" : !line ? "reading queue" : queueCountLabel({ status: incomplete ? "incomplete" : "live", running: home.live.length, waiting: home.waiting.length }) : null;
  // The view above a paired computer's runs always draws its totals, so its bars leave the sizes out.
  const pairedDisplay = useMemo(() => ({ ...display, showTotalBars: true, totalScope: "computer" as const }), [display]);
  const blocks = {
    mode, rail: false, runs, tasks, now, reads, point, computerActive: true, asks, askHost: host, menuOpen: pickerOpen,
    rootRef: cardRoot, finished, focus, focusBox, paceMs, shown: pageShown && near,
    incomplete: paired ? !!lines.queue && mayMissRuns(lines.queue.status) : incomplete,
    old: paired ? !!lines.queue && isLastSaved(lines.queue.status) : isOld(line?.at, now),
  };

  return (
    <div className="hrq-card" ref={cardRoot}>
      <style>{styles}</style>
      {/* Keep ComputerPicker mounted even when no paired computer exists so leaving the last one clears pickerOpen and menuOpen. */}
      <div className={`hrq-card-top${computers.hasPaired ? " has-picker" : ""}`} hidden={(!line || unreadable) && !computers.hasPaired}>
        <ComputerPicker
          computers={computers.list}
          selectedId={computers.effectiveId}
          onSelect={pickComputer}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          onOpen={computers.flushFleet}
          registerOverlay={registerPicker}
          queueCounts={queueCounts}
          queueNote={paired && lines.configured ? queueNoteLabel(lines.countOf(paired.id)) : undefined}
        />
        {!computers.hasPaired && (stopped || home.runs.length > 0 ? homeTotals : <span />)}
        <Button
          size="sm"
          variant="secondary"
          aria-expanded={customizeOpen}
          onClick={() => setCustomizeOpen((open) => !open)}
        >
          {customizeOpen ? "Done customizing" : "Customize"}
        </Button>
      </div>
      {computers.hasPaired && shownTotals && (
        <div className="hrq-card-totals">{shownTotals}</div>
      )}

      {customizeOpen && (
        <section className="hrq-customize" aria-label="Customize queue display">
          <div className="hrq-cust-head">
            <div className="hrq-menu-tabs" role="tablist" aria-label="Surface to customize">
              <button
                type="button"
                role="tab"
                aria-selected={editSurface === "list"}
                onClick={() => setEditSurface("list")}
              >
                Full list
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editSurface === "rail"}
                onClick={() => setEditSurface("rail")}
              >
                Rail
              </button>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => void saveDisplay(() => copySurfaceDisplay(store, editSurface, editSurface === "rail" ? "list" : "rail"))}
            >
              Apply to both
            </Button>
          </div>

          <div className="hrq-cust-views">
            <div className="hrq-disp-sec">
              <div className="hrq-menu-label">View</div>
              <div className="hrq-seg-pills" role="group" aria-label="Queue view">
                {VIEW_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={viewSetting.view === opt.id}
                    disabled={saving}
                    onClick={() => void saveView({ view: opt.id, where: viewSetting.where })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="hrq-disp-sec">
              <div className="hrq-menu-label">Show in</div>
              <div className="hrq-seg-pills" role="group" aria-label="Where block view shows">
                {WHERE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={viewSetting.where === opt.id}
                    disabled={saving}
                    onClick={() => void saveView({ view: viewSetting.view, where: opt.id })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <SurfaceDisplayEditor
            surface={editSurface}
            setting={displaySettings[editSurface]}
            saving={saving}
            extraChanged={editSurface === "list" && historyEnabled}
            extraToggle={editSurface === "list" && <label className="hrq-toggle-row">
              <input type="checkbox" checked={historyEnabled} disabled={saving} onChange={(event) => {
                const enabled = event.target.checked;
                void saveDisplay(() => store.set(HISTORY_SETTING, enabled));
              }} />
              <span><strong>Waiting history</strong><small>Show an optional history in the full list</small></span>
            </label>}
            onChange={(patch) => void saveDisplay(() => saveSurfaceDisplay(store, editSurface, patch))}
            onReset={() => void saveDisplay(async () => {
              await saveSurfaceDisplay(store, editSurface, { ...DEFAULT_SURFACE_DISPLAY });
              if (editSurface === "list") await store.set(HISTORY_SETTING, false);
            })}
          />
          {saveError && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
        </section>
      )}

      {paired ? (
        <PairedQueueView paired={paired} homeLabel={computers.homeLabel} lines={lines} stoppedAt={stoppedAt} now={now} onShowHome={() => pickComputer(null)}>
          {(runs.length > 0 || finished) && (
            <BlockView
              key={paired.id}
              {...blocks}
              readAt={lines.queue?.receivedAt ?? now}
              display={pairedDisplay}
              liveUsage={lines.queue?.use ?? null}
              supported={!!lines.queue?.use}
              trendPaceMs={SEND_EVERY_MS}
              trendGapMs={USE_WINDOW_MS}
              computer={paired.resources}
            />
          )}
        </PairedQueueView>
      ) : !line ? <Empty>{READING}</Empty> : unreadable ? <Empty>{UNREADABLE}</Empty> : stopped ? <StoppedNotice at={stoppedAt} now={now} /> : (
        <>
          {incomplete && <p className="hrq-note" role="status">{INCOMPLETE}</p>}
          {runs.length > 0 || finished ? (
            <BlockView
              {...blocks}
              readAt={line.at ?? now}
              display={display}
              liveUsage={liveUsage}
              supported={supported}
              computer={computer}
              computerLabel={computers.hasPaired ? computers.homeLabel : undefined}
              resourceSync={resourceSync}
              layeredTotals={layersTotals(mode, display, home.waiting.length, pageShown && near)}
            />
          ) : !incomplete && <Empty>No heavy runs right now</Empty>}
          {historyEnabled && <QueueHistoryView invoke={invoke} runs={runs} readAt={line.at ?? now} />}
        </>
      )}
      {stale && <p className="hrq-note">{stale}</p>}
    </div>
  );
}
