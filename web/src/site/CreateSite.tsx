import { useEffect, useState } from "react";
import { errorText } from "../api";
import type { Space } from "../spaces/spaces";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { adoptSite, createSite, DEFAULT_SITE_FOLDER } from "./site";

/**
 * "No site", with Create site, which makes the site in the default folder, using what's already
 * there. A default folder that's already there with an index.html is taken as the site without it.
 */
export function NoSite({ space, onCreated }: { space: Space; onCreated: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    adoptSite(space.id).then(
      (adopted) => adopted && onCreated(),
      () => undefined,
    );
  }, [space.id, onCreated]);
  const start = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await createSite(space.id, DEFAULT_SITE_FOLDER);
      onCreated();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <EmptyState
        icon="globe"
        label="No site"
        action={
          <button type="button" className="primary" disabled={busy} onClick={() => void start()}>
            Create site
          </button>
        }
      />
      {error && <ErrorState message={error} />}
    </>
  );
}
