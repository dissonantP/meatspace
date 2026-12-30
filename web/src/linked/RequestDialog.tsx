import type { LinkInfo, LinkRequestInfo } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState } from "../ui/StatePatterns";
import { approveRequest, rejectRequest } from "./linked";
import "./linked.css";

type Props = { request: LinkRequestInfo; onApproved: (link: LinkInfo) => void; onClose: () => void };

/** Another Meatspace asking for a link: the user approves or rejects it. */
export function RequestDialog({ request, onApproved, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = <T,>(done: Promise<T>, after: (value: T) => void) => {
    setBusy(true);
    setError(undefined);
    done.then(after).catch((e) => {
      setError(errorText(e));
      setBusy(false);
    });
  };
  return (
    <Dialog
      title={`${request.name} wants to link`}
      primary="Approve"
      primaryDisabled={busy}
      onPrimary={() => act(approveRequest(request.id), onApproved)}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="ms-delete"
          disabled={busy}
          onClick={() => act(rejectRequest(request.id), onClose)}
        >
          Reject
        </button>
      }
    >
      <p className="ms-dialog-text">
        Approve only if you just added this link on that machine and it shows this code:
        <strong className="ms-linked-code">{request.code}</strong>
      </p>
      <p className="ms-dialog-text">
        It can then connect to this machine over SSH, for this link only. It gets nothing until you choose what to
        share.
      </p>
      {request.already && (
        <p className="ms-dialog-text">
          It says it's the Meatspace of your link {request.already}. Approving adds a second link.
        </p>
      )}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
