import type { LinkInfo } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import type { Spaces } from "../spaces/spaces";
import { Dialog } from "../ui/Dialog";
import { ErrorState } from "../ui/StatePatterns";
import { changeLink } from "./linked";
import { SpacePick } from "./SpacePick";

/** Which of this Meatspace's spaces the agents over a link can message, from its list of spaces. */
export function ShareDialog({ link, data, onClose }: { link: LinkInfo; data: Spaces; onClose: () => void }) {
  const [spaces, setSpaces] = useState(link.gives.spaces);
  const [error, setError] = useState<string>();
  const save = () => {
    setError(undefined);
    changeLink(link.id, { gives: { ...link.gives, spaces } })
      .then(onClose)
      .catch((e) => setError(errorText(e)));
  };
  return (
    <Dialog title={`Spaces ${link.name} can message`} primary="Save" narrow onPrimary={save} onClose={onClose}>
      <SpacePick data={data} spaces={spaces} onChange={setSpaces} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
