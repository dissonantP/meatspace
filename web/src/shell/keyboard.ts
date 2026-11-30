/** The tallest the window has been at this width while no field was being typed in, and whether the keyboard is up now. */
export type KeyboardState = { width: number; tallest: number; up: boolean };

/**
 * Next state for a window of `width` x `height`. The keyboard counts as up only while a text field has the focus *and* the
 * window is shorter than it was with no field focused at this width. The reference height is re-measured whenever nothing
 * is being typed in, so a height recorded under other browser chrome (URL bar hidden, another window mode) can't stick
 * and hide the status bar with no keyboard up.
 */
export function nextKeyboard(
  prev: KeyboardState,
  width: number,
  height: number,
  editing: boolean,
  touch: boolean,
): KeyboardState {
  const tallest = !editing || width !== prev.width ? height : Math.max(prev.tallest, height);
  return { width, tallest, up: touch && editing && height < tallest };
}

function isEditing() {
  const el = document.activeElement;
  return (
    !!el &&
    (el.matches(
      "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=file]), textarea, select, [contenteditable]:not([contenteditable=false])",
    ) ||
      el.closest(".xterm") !== null)
  );
}

/**
 * Marks the page (`data-keyboard` on <html>) while a touch screen's keyboard is up, since the viewport meta's
 * interactive-widget=resizes-content then shrinks the window; the status bar steps aside for it (shell.css). It follows
 * the window's height, so it changes only as the keyboard opens and closes, never under a tap that moves the focus
 * between fields.
 */
export function watchKeyboard() {
  const touch = matchMedia("(pointer: coarse)");
  let state: KeyboardState = { width: 0, tallest: 0, up: false };
  const update = () => {
    state = nextKeyboard(state, innerWidth, innerHeight, isEditing(), touch.matches);
    document.documentElement.toggleAttribute("data-keyboard", state.up);
  };
  update();
  addEventListener("resize", update);
  // The focus arrives before the window shrinks, so a field gaining it keeps the height measured just before; losing it re-measures.
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", () => setTimeout(update));
  addEventListener("orientationchange", update);
}
