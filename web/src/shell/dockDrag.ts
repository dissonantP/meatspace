/** The drag data type of a dock tab: its space's id, which the pane beside the chat takes. */
export const DOCK_DRAG = "application/x-meatspace-space";

/** Whether a drag carries a dock tab. `types` is a frozen array in Chrome/Edge/Firefox but a DOMStringList in older engines, so don't call array methods on it directly. */
export function isDockDrag(types: ArrayLike<string> | undefined) {
  return Array.from(types ?? []).includes(DOCK_DRAG);
}
