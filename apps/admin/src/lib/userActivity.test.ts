import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivityTracker } from "./userActivity";

const IDLE = 1000;
let win: EventTarget;
let doc: EventTarget & { visibilityState: string };
beforeEach(() => {
  vi.useFakeTimers();
  win = new EventTarget();
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
});
afterEach(() => void vi.useRealTimers());

const setup = () => {
  const tracker = createActivityTracker(win, doc, IDLE);
  const changed = vi.fn();
  return { tracker, changed, unsubscribe: tracker.subscribe(changed) };
};

describe("createActivityTracker", () => {
  it("操作が止まって一定の時間がたつと離席、次の操作ですぐ戻る", () => {
    const { tracker, changed } = setup();
    vi.advanceTimersByTime(IDLE - 1);
    expect(tracker.isActive()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.isActive()).toBe(false);
    win.dispatchEvent(new Event("pointermove"));
    expect(tracker.isActive()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(IDLE);
    expect(tracker.isActive()).toBe(false);
  });

  it("操作が続くあいだは、最後の操作から数え直す", () => {
    const { tracker, changed } = setup();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(IDLE - 100);
      win.dispatchEvent(new Event("keydown"));
    }
    vi.advanceTimersByTime(IDLE - 1);
    expect(changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tracker.isActive()).toBe(false);
  });

  it("タブが表に戻ったら操作とみなす。裏に回ったときはみなさない", () => {
    const { tracker } = setup();
    vi.advanceTimersByTime(IDLE);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(tracker.isActive()).toBe(false);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(tracker.isActive()).toBe(true);
  });

  it("購読が無くなれば、イベントもタイマーも残さない", () => {
    const { changed, unsubscribe } = setup();
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
    win.dispatchEvent(new Event("pointerdown"));
    expect(vi.getTimerCount()).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });
});
