import { useState } from "react";
import { cliName } from "../agentClis";
import { CliLoginDialog } from "../terminals/CliLoginDialog";
import { AlertCard } from "./AlertCard";

/**
 * The end of a chat whose agent waits for its CLI's login, which expired, with Log in: a terminal
 * running the login. Once it's logged in, the waiting messages go on their own.
 */
export function LoginCard({ cli, spaceId, onChange }: { cli: string; spaceId: string; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <AlertCard
      action={
        <>
          <button type="button" className="primary" onClick={() => setOpen(true)}>
            Log in
          </button>
          {open && (
            <CliLoginDialog
              cli={cli}
              spaceId={spaceId}
              onClose={() => {
                setOpen(false);
                onChange();
              }}
            />
          )}
        </>
      }
    >
      {cliName(cli)} isn’t logged in
    </AlertCard>
  );
}
