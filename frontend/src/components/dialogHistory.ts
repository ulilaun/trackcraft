import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { UNSAFE_NavigationContext as NavigationContext, type Navigator } from "react-router-dom";

/**
 * Zurück im Browser schließt das offene Fenster, statt die Seite zu verlassen (RFC-0006 „Verlauf“).
 *
 * Über dem Eintrag der Seite liegt je offenem Fenster und je Schritt darin (`dialogStep`) ein Zwischeneintrag mit
 * derselben Adresse. Er entsteht am Router vorbei über `window.history`, der Router sieht also weiter dieselbe Seite.
 * Zurück nimmt den letzten Schritt zurück oder schließt das oberste Fenster; schließt es anders oder öffnet es eine
 * andere Seite, gehen erst alle Zwischeneinträge weg, damit im Verlauf kein leerer Schritt bleibt.
 */
interface Step {
  undo: () => void;
  redo: () => void;
}

interface Entry {
  close: () => void;
  busy: boolean;
  /** Schritte im Fenster, die Zurück bzw. Vor bewegt. */
  done: Step[];
  undone: Step[];
}

const MARK = "tcDialog";
const open: Entry[] = [];
let installed = false;
/** So viele Zwischeneinträge liegen über dem Eintrag der Seite. */
let depth = 0;
/** Wartet auf das eigene `history.go()`. */
let popping = false;
let waiting: (() => void)[] = [];

const marked = () => Number((window.history.state as Record<string, unknown> | null)?.[MARK] ?? 0);

/** Nimmt Zwischeneinträge weg, bis `target` übrig sind. */
function pop(from: number, target: number) {
  depth = target;
  popping = true;
  window.history.go(target - from);
}

/** Gleicht die Zwischeneinträge mit Fenstern und Schritten ab, sobald ein Wechsel von Fenster zu Fenster fertig ist. */
function sync() {
  if (!installed || popping) return;
  const want = open.reduce((n, e) => n + 1 + e.done.length, 0);
  if (want < depth) pop(depth, want);
  while (depth < want) window.history.pushState({ ...(window.history.state as object | null), [MARK]: ++depth }, "");
}

function onPopState() {
  if (popping) {
    popping = false;
    // Erst der Router, dann was auf das Wegnehmen gewartet hat
    setTimeout(() => {
      const run = waiting;
      waiting = [];
      for (const f of run) f();
      setTimeout(sync);
    });
    return;
  }
  const now = marked();
  const back = depth - now;
  const top = open.at(-1);
  if (back > 0) {
    depth = now;
    // Ein langer Druck auf Zurück kann mehrere Schritte auf einmal überspringen
    for (let left = back, i = open.length - 1; left > 0 && i >= 0; i--) {
      const e = open[i]!;
      for (let step; left > 0 && (step = e.done.pop()); left--) {
        step.undo();
        e.undone.push(step);
      }
      if (left > 0) {
        left--;
        if (!e.busy) e.close();
      }
    }
    setTimeout(sync);
  } else if (back < 0) {
    if (top && top.undone.length >= -back) {
      depth = now;
      for (let i = back; i < 0; i++) {
        const step = top.undone.pop()!;
        step.redo();
        top.done.push(step);
      }
    } else {
      // Mit „Vor“ auf einen verwaisten Zwischeneintrag: das Fenster ist längst zu
      pop(now, depth);
    }
  }
}

/**
 * Meldet eine Änderung im obersten Fenster als eigenen Schritt, den Zurück und Vor bewegen. Die Änderung selbst ist
 * schon geschehen.
 */
export function dialogStep(undo: () => void, redo: () => void) {
  const top = open.at(-1);
  if (!installed || !top) return;
  top.done.push({ undo, redo });
  top.undone = [];
  sync();
}

/** Ausführen, sobald kein Zwischeneintrag mehr oben liegt. */
function after(f: () => void) {
  if (depth === 0 && !popping) return f();
  waiting.push(f);
  if (!popping) pop(depth, 0);
}

/** Navigation der Seiten, die einen Zwischeneintrag vorher wegnimmt; einmal innerhalb des Routers einzusetzen. */
export function useDialogNavigation() {
  const ctx = useContext(NavigationContext);
  useLayoutEffect(() => {
    installed = true;
    depth = 0;
    popping = false;
    waiting = [];
    window.addEventListener("popstate", onPopState);
    // Neu geladen, während ein Fenster offen war
    if (marked()) pop(marked(), 0);
    return () => {
      installed = false;
      window.removeEventListener("popstate", onPopState);
    };
  }, []);
  return useMemo(() => {
    const nav = ctx.navigator;
    const navigator: Navigator = {
      createHref: (to) => nav.createHref(to),
      encodeLocation: nav.encodeLocation && ((to) => nav.encodeLocation!(to)),
      go: (delta) => after(() => nav.go(delta)),
      push: (...args) => after(() => nav.push(...args)),
      replace: (...args) => after(() => nav.replace(...args)),
    };
    return { ...ctx, navigator };
  }, [ctx]);
}

/** Meldet ein Fenster an, solange es gezeigt wird; während `busy` schließt Zurück es nicht. */
export function useDialogHistory(close: () => void, busy = false) {
  const entry = useRef<Entry>({ close, busy, done: [], undone: [] });
  useEffect(() => {
    entry.current.close = close;
    entry.current.busy = busy;
  }, [close, busy]);
  useEffect(() => {
    const e = entry.current;
    open.push(e);
    setTimeout(sync);
    return () => {
      open.splice(open.indexOf(e), 1);
      setTimeout(sync);
    };
  }, []);
}
