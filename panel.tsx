import type { PanelProps } from "@infinitary/contracts";
import { Empty, useMinute } from "@infinitary/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { BlockView } from "./blocks.tsx";
import { taskRequests } from "./cards/requests.ts";
import { ComputerPicker } from "./computer-picker.tsx";
import { formatKeptComputer } from "./computers.ts";
import { FocusBoxView } from "./focus-box.tsx";
import { shownFinished } from "./finished-view.tsx";
import { type Ended } from "./line.ts";
import { FoldedNews } from "./folded-news.tsx";
import { useHeaderMenus } from "./menu-popover.tsx";
import { PaceMenu } from "./pace.tsx";
import { SEND_EVERY_MS, USE_WINDOW_MS, isLastSaved, listsRuns, mayMissRuns } from "./paired.ts";
import { PairedQueueView } from "./paired-view.tsx";
import styles from "./queue.css";
import { StoppedNotice, StoppedTotals } from "./stopped-view.tsx";
import {
  useDisplaySettings,
  useFinishedList,
  useFinishedView,
  useFocus,
  useHelperRuns,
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
import { usePairedLines } from "./use-paired.ts";
import { ViewMenu } from "./view-menu.tsx";
import {
  CARD_ID,
  CARD_TITLE,
  INCOMPLETE,
  PACE_ASK,
  PAIRED_CARD_TITLE,
  READING,
  UNREADABLE,
  VIEW_ASK,
  activeViewFor,
  isOld,
  layersTotals,
  queueCountLabel,
  queueNoteLabel,
  staleLabel,
} from "./words.ts";

const NO_FINISHED: Ended[] = [];
const NO_ASKS: ReturnType<typeof taskRequests> = new Map();
const LINGER = 2 * 60_000;

export default function Panel({ store, invoke, reads, asks, rail, cards, point, view }: PanelProps) {
  const line = useLine({ store, invoke });
  const now = useMinute();
  const stoppedAt = useStopped({ store, invoke }, line, now);
  const stopped = stoppedAt !== undefined;
  // While stopped, the saved runs are old and most have ended, so nothing below may count or draw them.
  const home = useRunSections(stopped ? null : line);
  const [viewReady, setViewReady] = useState(false);
  const [displayReady, setDisplayReady] = useState(false);
  const viewSetting = useViewSetting(store, setViewReady);
  const displaySettings = useDisplaySettings(store, setDisplayReady);
  const display = displaySettings.rail;
  const helperRuns = useHelperRuns(store, invoke);
  const finishedList = useFinishedList(store, display.showFinished);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  const mode = activeViewFor(viewSetting, "rail");
  const unreadable = !stopped && !!line && "unreadable" in line;
  const incomplete = !stopped && !!line && "incomplete" in line;

  const root = useRef<HTMLDivElement>(null);
  const surface = useSurfaceVisible(root);
  const seen = surface.seen && !rail?.collapsed;
  const [pickedComputerId, selectComputer] = usePickedRailComputer(rail);
  // Held here, not in the view, which is drawn afresh when the queue cannot be read for a moment.
  const [waitingExpanded, setWaitingExpanded] = useState(false);
  // Tracks whether the rail has shown and has not yet hidden after its linger period so a hidden empty rail holds no resource subscription.
  const [railState, setRailState] = useState<"initial" | "shown" | "hidden">("initial");
  // A home whose own file cannot be read still shows its paired computers.
  const computerActive = stopped || unreadable || home.runs.length > 0 || pickedComputerId !== null || railState === "shown";
  // Readings are asked for while the rail can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { paceMs, liveUsage, computer, resourceSync, computers } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && home.live.length > 0 && seen,
    computerActive,
    selectedComputerId: pickedComputerId,
  });
  const supported = useReadingsSupported(invoke, liveUsage);
  const menus = useHeaderMenus(asks, root);
  const lines = usePairedLines({
    invoke, store, selectedId: computers.effectiveId, menuOpen: menus.pickerOpen, hasPaired: computers.hasPaired, native: computers.native, paceMs,
  });
  const paired = computers.isPaired ? computers.paired : null;
  // From here on, `runs` are those of the computer this window shows.
  const runs = paired ? lines.runs : home.runs;
  const finished = useFinishedView(paired ? (display.showFinished ? lines.finished : undefined) : finishedList, display.finishedWindow, now);
  // Only the rows the rail draws need their tasks; the rest are in the full list.
  const finishedShown = useMemo(() => finished ? shownFinished(finished, false) : undefined, [finished]);
  const tasks = useTasks(reads, runs, finishedShown);
  // Only the rail saves the last task shown, for the full list to edge.
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finishedShown ?? NO_FINISHED, saveLastViewed: true });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  // `asks` is already the header buttons' presses. A run on another computer cannot be asked to start from here.
  const requests = useMemo(() => paired ? NO_ASKS : taskRequests(tasks.values(), runs), [paired, tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);
  // The view above a paired computer's runs always draws its totals, so its bars leave the sizes out.
  const pairedDisplay = useMemo(() => ({ ...display, showTotalBars: true, totalScope: "computer" as const }), [display]);

  // Clear a stale paired selection once the host confirms that computer is no longer paired so an empty rail can hide and drop its subscription.
  useEffect(() => {
    if (computers.hasSnapshot && pickedComputerId !== null && !computers.list.some((c) => c.id === pickedComputerId)) {
      selectComputer(null);
    }
  }, [computers.hasSnapshot, computers.list, pickedComputerId, selectComputer]);

  // Most runs last seconds, so the panel stays up for two minutes after the last one leaves, or while inspecting a paired computer.
  const visible = stopped || unreadable || incomplete || home.runs.length > 0 || computers.isPaired;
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
    title: paired ? PAIRED_CARD_TITLE : CARD_TITLE,
    width: "wide",
    data: formatKeptComputer(computers.effectiveId),
  });
  const near = surface.pageShown && surface.near && !rail?.collapsed;
  const layeredTotals = layersTotals(mode, display, home.waiting.length, near);
  const stale = line && !stopped && !unreadable && !computers.isPaired ? staleLabel(line.at, now) : undefined;
  const homeCount = queueCountLabel({ status: incomplete ? "incomplete" : "live", running: home.live.length, waiting: home.waiting.length });
  const queueCounts = lines.configured ? (id: string | null) => id !== null
    ? queueCountLabel(lines.countOf(id))
    : stopped ? "stopped" : unreadable ? "queue unreadable" : !line ? "reading queue" : homeCount : null;
  const queue = paired && lines.queue;
  const blocks = {
    mode, rail: true, runs, tasks, now, reads, point, computerActive, asks: requests, askHost: host, menuOpen: menus.menuOpen,
    rootRef: root, finished, onShowAllFinished: openLine, focus, focusBox, paceMs, shown: near, waitingExpanded, onExpandWaiting: setWaitingExpanded,
    incomplete: paired ? !!queue && mayMissRuns(queue.status) : incomplete,
    old: paired ? !!queue && isLastSaved(queue.status) : isOld(line?.at, now),
  };

  // One tree in every state, so header menus stay open while the first reading arrives.
  return (
    <div className="hrq" ref={root}>
      <style>{styles}</style>
      {/* A computer's start line is its own news, so another computer starts with none. */}
      <FoldedNews
        key={paired?.id ?? "home"}
        summarize={rail?.summarize}
        runs={runs}
        tasks={tasks}
        shown={visible}
        unreadable={!paired && unreadable}
        stoppedAt={queue && listsRuns(queue.status) ? undefined : stoppedAt}
        collapsed={!!rail?.collapsed}
        computer={paired?.label}
        noQueue={paired && !(queue && listsRuns(queue.status)) ? (queue ? queueCountLabel(queue) : "reading queue")
          : !paired && incomplete && !runs.length ? homeCount : undefined}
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
        helperRuns={helperRuns}
        root={root}
        open={menus.active === VIEW_ASK}
        askedSeq={menus.active === VIEW_ASK ? menus.seq : 0}
        onClose={menus.close[VIEW_ASK]}
        registerHeight={menus.register[VIEW_ASK]}
      />
      {/* Keep ComputerPicker mounted across unreadable/empty states so its close effect clears menus.pickerOpen. */}
      <ComputerPicker
        computers={computers.list}
        selectedId={computers.effectiveId}
        onSelect={selectComputer}
        open={menus.pickerOpen}
        onOpenChange={menus.setPickerOpen}
        onOpen={computers.flushFleet}
        registerOverlay={menus.register.picker}
        queueCounts={queueCounts}
        queueNote={paired && lines.configured ? queueNoteLabel(lines.countOf(paired.id)) : undefined}
      />
      {paired ? (
        <PairedQueueView paired={paired} homeLabel={computers.homeLabel} lines={lines} stoppedAt={stoppedAt} now={now} onShowHome={() => selectComputer(null)} totals memoryOwners={{ ...host, surface: "rail", paceMs, enabled: display.showMemoryOwners, available: true, paired: true, homeLabel: computers.homeLabel }}>
          {(runs.length > 0 || finished) && (
            <BlockView
              key={paired.id}
              {...blocks}
              readAt={queue?.receivedAt ?? now}
              display={pairedDisplay}
              liveUsage={queue?.use ?? null}
              supported={!!queue?.use}
              trendPaceMs={SEND_EVERY_MS}
              trendGapMs={USE_WINDOW_MS}
              computer={paired.resources}
              totals={false}
            />
          )}
        </PairedQueueView>
      ) : !line || unreadable ? <Empty>{line ? UNREADABLE : READING}</Empty> : stopped ? (
        <>
          {display.showTotalBars && <StoppedTotals computer={computer} computerLabel={computers.hasPaired ? computers.homeLabel : undefined} />}
          <StoppedNotice at={stoppedAt} now={now} />
        </>
      ) : (
        <>
          {incomplete && <p className="hrq-note" role="status">{INCOMPLETE}</p>}
          {(!incomplete || runs.length > 0 || finished) && (
            <BlockView
              {...blocks}
              readAt={line.at ?? now}
              display={display}
              liveUsage={liveUsage}
              supported={supported}
              computer={computer}
              computerLabel={computers.hasPaired ? computers.homeLabel : undefined}
              resourceSync={resourceSync}
              layeredTotals={layeredTotals}
              runTextShown={seen && helperRuns.supported}
            />
          )}
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      )}
    </div>
  );
}
