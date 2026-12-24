/** The drag data type of a pin: its space's id, which the pane beside the chat takes. */
export const PIN_DRAG = "application/x-meatspace-space";

/** Whether a drag carries a pin. `types` is a frozen array in Chrome/Edge/Firefox but a DOMStringList in older engines, so don't call array methods on it directly. */
export function isPinDrag(types: ArrayLike<string> | undefined) {
  return Array.from(types ?? []).includes(PIN_DRAG);
}
