import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { UNSAFE_NavigationContext as NavigationContext, type Navigator } from "react-router-dom";

/**
 * Zurück im Browser schließt das offene Fenster, statt die Seite zu verlassen (RFC-0006 „Verlauf“).
 *
 * Solange ein Fenster offen ist, liegt über dem Eintrag der Seite ein Zwischeneintrag mit derselben Adresse. Er entsteht
 * am Router vorbei über `window.history`, der Router sieht also weiter dieselbe Seite. Zurück nimmt den Zwischeneintrag
 * weg und schließt das oberste Fenster; schließt es anders oder öffnet es eine andere Seite, geht erst der
 * Zwischeneintrag weg, damit im Verlauf kein leerer Schritt bleibt.
 */
interface Entry {
  close: () => void;
  busy: boolean;
}

const MARK = "tcDialog";
const open: Entry[] = [];
let installed = false;
/** Der Zwischeneintrag liegt oben. */
let guard = false;
/** Wartet auf das eigene `history.back()`. */
let popping = false;
let waiting: (() => void)[] = [];

const marked = () => !!(window.history.state as Record<string, unknown> | null)?.[MARK];

function pop() {
  guard = false;
  popping = true;
  window.history.back();
}

/** Gleicht den Zwischeneintrag mit den offenen Fenstern ab, sobald ein Wechsel von Fenster zu Fenster fertig ist. */
function sync() {
  if (!installed || popping) return;
  if (open.length > 0 && !guard) {
    window.history.pushState({ ...(window.history.state as object | null), [MARK]: true }, "");
    guard = true;
  } else if (open.length === 0 && guard) pop();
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
  if (guard && !marked()) {
    guard = false;
    const top = open.at(-1);
    if (top && !top.busy) top.close();
    setTimeout(sync);
  } else if (!guard && marked()) {
    // Mit „Vor“ auf einen verwaisten Zwischeneintrag: das Fenster ist längst zu
    pop();
  }
}

/** Ausführen, sobald kein Zwischeneintrag mehr oben liegt. */
function after(f: () => void) {
  if (!guard && !popping) return f();
  waiting.push(f);
  if (!popping) pop();
}

/** Navigation der Seiten, die einen Zwischeneintrag vorher wegnimmt; einmal innerhalb des Routers einzusetzen. */
export function useDialogNavigation() {
  const ctx = useContext(NavigationContext);
  useLayoutEffect(() => {
    installed = true;
    guard = false;
    popping = false;
    waiting = [];
    window.addEventListener("popstate", onPopState);
    // Neu geladen, während ein Fenster offen war
    if (marked()) pop();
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
  const entry = useRef<Entry>({ close, busy });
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
