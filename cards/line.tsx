import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty, useMinute } from "@infinitary/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { BlockView } from "../blocks.tsx";
import { ComputerPicker, PairedComputerNotice, PairedComputerStatus } from "../computer-picker.tsx";
import { FocusBoxView } from "../focus-box.tsx";
import { type Ended, type Run, type RunUsage } from "../line.ts";
import { useOverlayHeight } from "../menu-popover.tsx";
import styles from "../queue.css";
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
  useSurfaceReadings,
  useSurfaceVisible,
  useTasks,
  useViewSetting,
} from "../use-line.ts";
import {
  READING,
  type SurfaceName,
  UNREADABLE,
  VIEW_KEY,
  VIEW_OPTIONS,
  type ViewSetting,
  WHERE_OPTIONS,
  activeViewFor,
  copySurfaceDisplay,
  layersTotals,
  saveSurfaceDisplay,
  staleLabel,
} from "../words.ts";
import { taskRequests } from "./requests.ts";

const NO_FINISHED: Ended[] = [];
const NO_RUNS: Run[] = [];
const NO_USAGE: Record<string, RunUsage | undefined> = {};

export default function LineCard({ store, invoke, reads, point, view, card }: PanelProps) {
  const line = useLine({ store, invoke });
  const { runs, live, waiting } = useRunSections(line);
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const display = displaySettings.list;
  const finishedList = useFinishedList(store, display.showFinished);
  const finished = useFinishedView(finishedList, display.finishedWindow, now);
  const tasks = useTasks(reads, runs, finished?.runs);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finished?.runs ?? NO_FINISHED, saveLastViewed: false });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  const mode = activeViewFor(viewSetting, "list");
  const unreadable = !!line && "unreadable" in line;

  const cardRoot = useRef<HTMLDivElement>(null);
  const [pickedComputerId, selectComputer] = usePickedCardComputer(card);
  const computerActive = !unreadable;
  // Readings are asked for while the card can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { pageShown, seen, near } = useSurfaceVisible(cardRoot);
  const { paceMs, liveUsage, computer, resourceSync, computers } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && live.length > 0 && seen,
    computerActive,
    selectedComputerId: pickedComputerId,
  });
  const supported = useReadingsSupported(invoke, liveUsage);

  useEffect(() => {
    if (computers.hasSnapshot && pickedComputerId !== null && !computers.list.some((c) => c.id === pickedComputerId)) {
      selectComputer(null);
    }
  }, [computers.hasSnapshot, computers.list, pickedComputerId, selectComputer]);

  const [pickerOpen, setPickerOpen] = useState(false);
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

  const asks = useMemo(() => taskRequests(tasks.values(), runs), [tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);
  const stale = line && !computers.isPaired ? staleLabel(line.at, now) : undefined;
  const usageByRun = liveUsage?.runs ?? {};

  return (
    <div className="hrq-card" ref={cardRoot}>
      <style>{styles}</style>
      {line && !unreadable && (
        computers.hasPaired ? (
          <>
            <div className="hrq-card-top has-picker">
              <ComputerPicker
                computers={computers.list}
                selectedId={computers.effectiveId}
                onSelect={selectComputer}
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                onOpen={computers.flushFleet}
                registerOverlay={registerPicker}
              />
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={customizeOpen}
                onClick={() => setCustomizeOpen((open) => !open)}
              >
                {customizeOpen ? "Done customizing" : "Customize"}
              </Button>
            </div>
            {(computers.isPaired && computers.paired) ? (
              <div className="hrq-card-totals">
                <TotalBars
                  scope="computer"
                  visible
                  computer={computers.paired.resources}
                  runs={NO_RUNS}
                  usageByRunId={NO_USAGE}
                  computerLabel={computers.paired.label}
                />
              </div>
            ) : runs.length > 0 ? (
              <div className="hrq-card-totals">
                <TotalBars
                  scope={display.totalScope}
                  visible={display.showTotalBars}
                  computer={computer}
                  runs={live}
                  usageByRunId={usageByRun}
                  layered={display.totalScope === "computer" && layersTotals(mode, display, waiting.length, pageShown && near)}
                  computerLabel={computers.homeLabel}
                />
              </div>
            ) : null}
          </>
        ) : (
          <div className="hrq-card-top">
            {runs.length > 0 ? (
              <TotalBars
                scope={display.totalScope}
                visible={display.showTotalBars}
                computer={computer}
                runs={live}
                usageByRunId={usageByRun}
                layered={display.totalScope === "computer" && layersTotals(mode, display, waiting.length, pageShown && near)}
              />
            ) : <span />}
            <Button
              size="sm"
              variant="secondary"
              aria-expanded={customizeOpen}
              onClick={() => setCustomizeOpen((open) => !open)}
            >
              {customizeOpen ? "Done customizing" : "Customize"}
            </Button>
          </div>
        )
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
            onChange={(patch) => void saveDisplay(() => saveSurfaceDisplay(store, editSurface, patch))}
          />
          {saveError && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
        </section>
      )}

      {!line ? <Empty>{READING}</Empty> : unreadable ? <Empty>{UNREADABLE}</Empty> : computers.isPaired && computers.paired ? (
        <div className="hrq-paired">
          <PairedComputerStatus
            status={computers.paired.status}
            unknownReason={computers.paired.unknownReason}
            memoryPressure={computers.paired.memoryPressure}
          />
          <PairedComputerNotice
            pairedLabel={computers.paired.label}
            homeLabel={computers.homeLabel}
            runningCount={live.length}
            waitingCount={waiting.length}
            onShowHome={() => selectComputer(null)}
          />
        </div>
      ) : !runs.length && !finished ? <Empty>No heavy runs right now</Empty> : (
        <BlockView
          mode={mode}
          rail={false}
          runs={runs}
          tasks={tasks}
          now={now}
          readAt={line.at ?? now}
          reads={reads}
          point={point}
          display={display}
          liveUsage={liveUsage}
          supported={supported}
          computer={computer}
          computerActive={computerActive}
          computerLabel={computers.hasPaired ? computers.homeLabel : undefined}
          resourceSync={resourceSync}
          asks={asks}
          askHost={host}
          menuOpen={pickerOpen}
          rootRef={cardRoot}
          layeredTotals={layersTotals(mode, display, waiting.length, pageShown && near)}
          finished={finished}
          focus={focus}
          focusBox={focusBox}
          paceMs={paceMs}
        />
      )}
      {stale && <p className="hrq-note">{stale}</p>}
    </div>
  );
}
