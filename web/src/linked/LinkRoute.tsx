import { type ReactNode, useEffect, useState } from "react";
import { PageHead } from "../admin/PageHead";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { LinkSettings } from "./LinkSettings";
import { useLinked, useLinkRequests } from "./linked";

const toList = () => navigate({ view: "admin", section: "links" }, { replace: true });

/**
 * Admin › Links › what the address names: a link's own page, by its name. A request to link is answered over the list,
 * so it stays on it.
 */
export function LinkRoute({ item, spaces, list }: { item: string; spaces: Spaces; list: ReactNode }) {
  const { value: links, error, refresh } = useLinked();
  const requests = useLinkRequests();
  // Which it is, settled once: an answered request leaves the list of them.
  const [asked, setAsked] = useState<boolean>();
  const known = requests.value?.some((r) => r.id === item);
  if (asked === undefined && known !== undefined) setAsked(known);
  // Followed by its id from then on, so renaming it doesn't lose it.
  const [id, setId] = useState<string>();
  const link = links?.find((l) => (id ? l.id === id : l.name === item));
  if (link && !id) setId(link.id);
  const name = link?.name;
  useEffect(() => {
    if (name && name !== item) navigate({ view: "admin", section: "links", item: name }, { replace: true });
  }, [name, item]);
  if (asked) return list;
  return (
    <>
      <PageHead title={name ?? item} section="links" list="Links" />
      {!links || asked === undefined ? (
        error || requests.error ? (
          <ErrorState message={error ?? requests.error ?? ""} onRetry={refresh} />
        ) : (
          <LoadingState />
        )
      ) : link ? (
        <LinkSettings key={link.id} link={link} data={spaces} onChanged={refresh} onRemoved={toList} />
      ) : (
        <EmptyState label={`There's no link called ${item}.`} />
      )}
    </>
  );
}
