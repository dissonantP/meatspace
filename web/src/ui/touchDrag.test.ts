import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { trackTouch } from "./touchDrag";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { elementFromPoint: () => null });
  vi.stubGlobal(
    "MouseEvent",
    class extends Event {
      constructor(type: string, init: MouseEventInit) {
        super(type, init);
        Object.assign(this, { clientX: init.clientX, clientY: init.clientY });
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const node = new EventTarget() as HTMLElement;
  const drag = { onPick: vi.fn(), onOver: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn() };
  const menu = vi.fn();
  const stop = trackTouch(node, () => drag, { current: false });
  node.addEventListener("contextmenu", menu);
  const finger = (type: string, x: number) => {
    const at = [{ clientX: x, clientY: 0 }];
    const e = Object.assign(new Event(type, { cancelable: true }), { touches: at, changedTouches: at });
    node.dispatchEvent(e);
    return e;
  };
  return { drag, menu, finger, stop };
}

test("a finger that moves before the hold scrolls, and picks nothing up", () => {
  const { drag, finger } = setup();
  finger("touchstart", 0);
  expect(finger("touchmove", 30).defaultPrevented).toBe(false);
  vi.advanceTimersByTime(1000);
  finger("touchend", 30);
  expect(drag.onPick).not.toHaveBeenCalled();
});

test("after a hold, moving drags and stops the scrolling", () => {
  const { drag, menu, finger } = setup();
  finger("touchstart", 0);
  vi.advanceTimersByTime(300);
  expect(drag.onPick).toHaveBeenCalledWith({ x: 0, y: 0 });
  expect(finger("touchmove", 30).defaultPrevented).toBe(true);
  finger("touchend", 40);
  expect(drag.onOver).toHaveBeenCalledWith(undefined, { x: 30, y: 0 });
  expect(drag.onDrop).toHaveBeenCalledWith(undefined, { x: 40, y: 0 });
  expect(menu).not.toHaveBeenCalled();
});

test("a hold let go without moving opens the menu at the finger", () => {
  const { drag, menu, finger } = setup();
  finger("touchstart", 7);
  vi.advanceTimersByTime(300);
  finger("touchend", 7);
  expect(drag.onCancel).toHaveBeenCalled();
  expect(menu.mock.calls[0]?.[0]).toMatchObject({ clientX: 7 });
});

test("what's held is put down if its element goes", () => {
  const { drag, finger, stop } = setup();
  finger("touchstart", 0);
  vi.advanceTimersByTime(300);
  stop();
  expect(drag.onCancel).toHaveBeenCalled();
});
