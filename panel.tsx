import type { PanelProps } from "@infinitary/contracts";
import { Empty, useMinute } from "@infinitary/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { BlockView } from "./blocks.tsx";
import { taskRequests } from "./cards/requests.ts";
import { ComputerPicker, PairedRailView } from "./computer-picker.tsx";
import { type ComputerSummary, formatKeptComputer } from "./computers.ts";
import { FocusBoxView } from "./focus-box.tsx";
import { shownFinished } from "./finished-view.tsx";
import { type Ended } from "./line.ts";
import { FoldedNews } from "./folded-news.tsx";
import { useHeaderMenus } from "./menu-popover.tsx";
import { PaceMenu } from "./pace.tsx";
import styles from "./queue.css";
import { StoppedNotice, StoppedTotals } from "./stopped-view.tsx";
import {
  useDisplaySettings,
  useFinishedList,
  useFinishedView,
  useFocus,
  useLine,
  usePickedRailComputer,
  useReadOnEnable,
  useReadingsSupported,
  useRunSections,
  useStopped,
  useSurfaceReadings,
  useSurfaceVisible,
  useTasks,
  useViewSetting,
} from "./use-line.ts";
import { ViewMenu } from "./view-menu.tsx";
import {
  CARD_ID,
  CARD_TITLE,
  PACE_ASK,
  READING,
  UNREADABLE,
  VIEW_ASK,
  activeViewFor,
  layersTotals,
  staleLabel,
} from "./words.ts";

const NO_FINISHED: Ended[] = [];
const NO_COMPUTERS: ComputerSummary[] = [];
const LINGER = 2 * 60_000;

export default function Panel({ store, invoke, reads, asks, rail, cards, point, view }: PanelProps) {
  const line = useLine({ store, invoke });
  const now = useMinute();
  const stoppedAt = useStopped({ store, invoke }, line, now);
  const stopped = stoppedAt !== undefined;
  // While stopped, the saved runs are old and most have ended, so nothing below may count or draw them.
  const { runs, live, waiting } = useRunSections(stopped ? null : line);
  const [viewReady, setViewReady] = useState(false);
  const [displayReady, setDisplayReady] = useState(false);
  const viewSetting = useViewSetting(store, setViewReady);
  const displaySettings = useDisplaySettings(store, setDisplayReady);
  const display = displaySettings.rail;
  const finishedList = useFinishedList(store, display.showFinished);
  const finished = useFinishedView(finishedList, display.finishedWindow, now);
  // Only the rows the rail draws need their tasks; the rest are in the full list.
  const finishedShown = useMemo(() => finished ? shownFinished(finished, false) : undefined, [finished]);
  const tasks = useTasks(reads, runs, finishedShown);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  // Only the rail saves the last task shown, for the full list to edge.
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finishedShown ?? NO_FINISHED, saveLastViewed: true });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  const mode = activeViewFor(viewSetting, "rail");
  const unreadable = !stopped && !!line && "unreadable" in line;

  // `asks` is already the header buttons' presses.
  const requests = useMemo(() => taskRequests(tasks.values(), runs), [tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);

  const root = useRef<HTMLDivElement>(null);
  const surface = useSurfaceVisible(root);
  const seen = surface.seen && !rail?.collapsed;
  const [pickedComputerId, selectComputer] = usePickedRailComputer(rail);
  // Tracks whether the rail has shown and has not yet hidden after its linger period so a hidden empty rail holds no resource subscription.
  const [railState, setRailState] = useState<"initial" | "shown" | "hidden">("initial");
  const computerActive = !unreadable && (stopped || runs.length > 0 || pickedComputerId !== null || railState === "shown");
  // Readings are asked for while the rail can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { paceMs, liveUsage, computer, resourceSync, computers } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && live.length > 0 && seen,
    computerActive,
    selectedComputerId: pickedComputerId,
  });
  const supported = useReadingsSupported(invoke, liveUsage);

  // Clear a stale paired selection once the host confirms that computer is no longer paired so an empty rail can hide and drop its subscription.
  useEffect(() => {
    if (computers.hasSnapshot && pickedComputerId !== null && !computers.list.some((c) => c.id === pickedComputerId)) {
      selectComputer(null);
    }
  }, [computers.hasSnapshot, computers.list, pickedComputerId, selectComputer]);

  // Most runs last seconds, so the panel stays up for two minutes after the last one leaves, or while inspecting a paired computer.
  const visible = stopped || unreadable || runs.length > 0 || computers.isPaired;
  const shown = useRef(false);
  const loaded = line !== null;
  const waitingForKeptComputer = pickedComputerId !== null && !computers.hasSnapshot;
  // Depend on whether a reading has loaded, not on the reading. A new object arrives on every saved reading, at least once a minute, and would restart the hide timer.
  useEffect(() => {
    if (!rail || !line || !viewReady || !displayReady || waitingForKeptComputer) return;
    if (visible) {
      shown.current = true;
      setRailState("shown");
      rail.show(true);
      return;
    }
    const hide = () => {
      setRailState("hidden");
      rail.show(false, "No heavy runs");
    };
    if (!shown.current) return hide();
    const timer = setTimeout(hide, LINGER);
    return () => clearTimeout(timer);
  }, [rail, loaded, visible, viewReady, displayReady, waitingForKeptComputer]);

  const openLine = () => void cards.emit({
    id: CARD_ID,
    view: "line",
    title: CARD_TITLE,
    width: "wide",
    data: formatKeptComputer(computers.effectiveId),
  });
  const layeredTotals = layersTotals(mode, display, waiting.length, surface.pageShown && surface.near && !rail?.collapsed);
  const stale = line && !stopped && !unreadable && !computers.isPaired ? staleLabel(line.at, now) : undefined;
  const menus = useHeaderMenus(asks, root);

  // One tree in every state, so header menus stay open while the first reading arrives.
  return (
    <div className="hrq" ref={root}>
      <style>{styles}</style>
      <FoldedNews
        summarize={rail?.summarize}
        runs={runs}
        tasks={tasks}
        shown={visible}
        unreadable={unreadable}
        stoppedAt={stoppedAt}
        collapsed={!!rail?.collapsed}
      />
      <PaceMenu
        store={store}
        invoke={invoke}
        root={root}
        open={menus.active === PACE_ASK}
        askedSeq={menus.active === PACE_ASK ? menus.seq : 0}
        onClose={menus.close[PACE_ASK]}
        registerHeight={menus.register[PACE_ASK]}
      />
      <ViewMenu
        store={store}
        root={root}
        open={menus.active === VIEW_ASK}
        askedSeq={menus.active === VIEW_ASK ? menus.seq : 0}
        onClose={menus.close[VIEW_ASK]}
        registerHeight={menus.register[VIEW_ASK]}
      />
      {/* Keep ComputerPicker mounted across unreadable/empty states so its close effect clears menus.pickerOpen. */}
      <ComputerPicker
        computers={!line || unreadable ? NO_COMPUTERS : computers.list}
        selectedId={computers.effectiveId}
        onSelect={selectComputer}
        open={menus.pickerOpen}
        onOpenChange={menus.setPickerOpen}
        onOpen={computers.flushFleet}
        registerOverlay={menus.register.picker}
      />
      {!line || unreadable ? <Empty>{line ? UNREADABLE : READING}</Empty> : (
        <>
          {computers.isPaired && computers.paired ? (
            <PairedRailView
              paired={computers.paired}
              homeLabel={computers.homeLabel}
              runningCount={live.length}
              waitingCount={waiting.length}
              stoppedAt={stoppedAt}
              now={now}
              onShowHome={() => selectComputer(null)}
            />
          ) : stopped ? (
            <>
              {display.showTotalBars && <StoppedTotals computer={computer} computerLabel={computers.hasPaired ? computers.homeLabel : undefined} />}
              <StoppedNotice at={stoppedAt} now={now} />
            </>
          ) : (
            <BlockView
              mode={mode}
              rail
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
              asks={requests}
              askHost={host}
              menuOpen={menus.menuOpen}
              rootRef={root}
              layeredTotals={layeredTotals}
              finished={finished}
              onShowAllFinished={openLine}
              focus={focus}
              focusBox={focusBox}
              paceMs={paceMs}
            />
          )}
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      )}
    </div>
  );
}
