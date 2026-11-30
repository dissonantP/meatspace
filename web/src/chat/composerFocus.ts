import { useEffect, useState } from "react";

/** Set to focus the next composer that shows, once (first run's Start lands in Home's chat with it focused). */
let pending = false;

export const focusNextComposer = () => {
  pending = true;
};

/** Whether this composer takes the focus asked for: only the first to mount after the ask does. */
export function useComposerFocus(): boolean {
  const [focus] = useState(() => pending);
  useEffect(() => {
    if (focus) pending = false;
  }, [focus]);
  return focus;
}
