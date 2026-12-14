// Entry point: loads the other modules, restores the tabs and starts listening to the server.

import "./input.ts";
import { readingBlockIndex, readingReferenceY } from "./lines.ts";
import { bar, content, statusBar } from "./dom.ts";
import { active, configWarnings, editable, editor, setActive } from "./state.ts";
import {
  invalidateBlocks,
  moveBlock,
  navigationBlocks,
  programmaticScrollTarget,
  readingCursorState,
  referenceY,
  scheduleReadingIndicator,
  scrollMax,
  setProgrammaticScrollTarget,
} from "./reading.ts";
import { closeHints } from "./findbar.ts";
import { notify, syncLayoutMetrics } from "./status.ts";
import { currentPath, ensureTab, persistTabs, renderTabs, restoreTabs } from "./tabs.ts";
import { loadEditorModule } from "./editing.ts";
import { connectEvents, showIndex, showTab } from "./navigation.ts";

history.scrollRestoration = "manual";

restoreTabs();
renderTabs();
syncLayoutMetrics();
connectEvents();

const relayout = () => {
  closeHints();
  invalidateBlocks();
  syncLayoutMetrics();
  scheduleReadingIndicator();
};

window.addEventListener(
  "scroll",
  () => {
    const blocks = navigationBlocks();
    const maxScroll = scrollMax();
    if (programmaticScrollTarget !== undefined && Math.abs(scrollY - programmaticScrollTarget) <= 2) {
      setProgrammaticScrollTarget(undefined);
      scheduleReadingIndicator();
      return;
    }
    setProgrammaticScrollTarget(undefined);
    const readingY = readingReferenceY(
      referenceY() + scrollY,
      statusBar.getBoundingClientRect().top + scrollY,
      scrollY,
      maxScroll,
    );
    const next = readingBlockIndex(blocks, readingY, scrollY, maxScroll);
    readingCursorState.set(next, blocks.length);
    scheduleReadingIndicator();
  },
  { passive: true },
);
// At the scroll limits (or in documents without scroll) the wheel no longer produces
// `scroll` events: it is translated into block cursor steps up to the first/last.
let wheelAccum = 0;
let wheelTime = 0;
window.addEventListener(
  "wheel",
  (event) => {
    if (editor || !active || !editable || event.ctrlKey || event.deltaY === 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[role="dialog"]')) return;

    const direction = event.deltaY > 0 ? 1 : -1;
    const maxScroll = scrollMax();
    const atEdge =
      maxScroll <= 1 ||
      (direction < 0 && scrollY <= 0) ||
      (direction > 0 && scrollY >= maxScroll - 1);
    if (!atEdge) {
      wheelAccum = 0;
      return;
    }

    const now = performance.now();
    if (now - wheelTime > 200 || Math.sign(wheelAccum) !== direction) wheelAccum = 0;
    wheelTime = now;
    wheelAccum += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    if (Math.abs(wheelAccum) < 40) return;
    wheelAccum = 0;
    moveBlock(direction);
  },
  { passive: true },
);
// Outside the ResizeObserver callback: relayout changes metrics/styles of what
// is observed and the browser warns "ResizeObserver loop completed with undelivered
// notifications" (the Bun overlay shows it as a Runtime error).
let relayoutFrame = 0;
const scheduleRelayout = () => {
  if (relayoutFrame) return;
  relayoutFrame = requestAnimationFrame(() => {
    relayoutFrame = 0;
    relayout();
  });
};

window.addEventListener("resize", scheduleRelayout);

if (typeof ResizeObserver !== "undefined") {
  const observer = new ResizeObserver(scheduleRelayout);
  observer.observe(bar);
  observer.observe(statusBar);
  observer.observe(content);
}

const initialPath = currentPath();
if (configWarnings.length > 0) {
  for (const warning of configWarnings) console.warn(`markvi config: ${warning}`);
}
if (initialPath) {
  const tab = ensureTab(initialPath);
  setActive(tab);
  persistTabs();
  renderTabs();
  void showTab(tab);
} else {
  void showIndex();
}

// With the first view already painted, the editor is downloaded in an idle slot: when
// pressing `a` it's usually ready and startup doesn't pay for its parsing and evaluation.
{
  const preload = () => void loadEditorModule().catch(() => undefined);
  if ("requestIdleCallback" in window) requestIdleCallback(preload, { timeout: 3000 });
  else setTimeout(preload, 500);
}

// A warning to the user (all go to the console); `:config` reminds where it is read from.
if (configWarnings.length > 0) {
  const more = configWarnings.length > 1 ? ` (+${configWarnings.length - 1} more, see the console)` : "";
  notify(`Config: ${configWarnings[0]}${more}`, "warn", 10000);
}
