import { useSyncExternalStore } from "react";

/** 操作がこれだけ無ければ、離席とみなす（ミリ秒） */
export const IDLE_AFTER_MS = 5 * 60_000;

/** 操作とみなすイベント。別のアプリからこの画面へ戻ったとき（focus・visibilitychange）も入れる */
const WINDOW_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "focus"] as const;

type Target = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * 操作しているか（最後の操作から `idleAfterMs` 以内か）を見張る。だれも購読していないあいだは、イベントもタイマーも持たない。
 * イベントのたびにはタイマーを掛け直さず、時刻だけを控える（pointermove は続けて何度も来る）。
 */
export function createActivityTracker(win: Target, doc: Target & { readonly visibilityState: string }, idleAfterMs = IDLE_AFTER_MS) {
  const listeners = new Set<() => void>();
  let active = true;
  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const set = (next: boolean) => {
    if (active === next) return;
    active = next;
    for (const l of listeners) l();
  };
  const check = () => {
    const left = lastAt + idleAfterMs - Date.now();
    if (left > 0) {
      timer = setTimeout(check, left);
      return;
    }
    timer = undefined;
    set(false);
  };
  const touch = () => {
    lastAt = Date.now();
    timer ??= setTimeout(check, idleAfterMs);
    set(true);
  };
  const onVisibility = () => {
    if (doc.visibilityState === "visible") touch();
  };
  const start = () => {
    for (const name of WINDOW_EVENTS) win.addEventListener(name, touch, { passive: true, capture: true });
    doc.addEventListener("visibilitychange", onVisibility);
    touch();
  };
  const stop = () => {
    for (const name of WINDOW_EVENTS) win.removeEventListener(name, touch, { capture: true });
    doc.removeEventListener("visibilitychange", onVisibility);
    clearTimeout(timer);
    timer = undefined;
  };

  return {
    isActive: () => active,
    subscribe(listener: () => void) {
      if (listeners.size === 0) start();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
  };
}

let tracker: ReturnType<typeof createActivityTracker> | undefined;
const shared = () => (tracker ??= createActivityTracker(window, document));
const subscribe = (listener: () => void) => shared().subscribe(listener);
const isActive = () => shared().isActive();

/** この画面を操作しているか。操作が `IDLE_AFTER_MS` 無いと false になり、次の操作で true に戻る */
export const useUserActive = (): boolean => useSyncExternalStore(subscribe, isActive);
