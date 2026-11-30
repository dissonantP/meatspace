import type { DocRef } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../api";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { docWhere, getLinkedFrom, leaf } from "./docs";

/** The docs that link to this one, from any space, each opening on a click; nothing while there are none. */
export function LinkedFrom({ space, name, onOpen }: { space: string; name: string; onOpen: (ref: DocRef) => void }) {
  const [refs, setRefs] = useState<DocRef[]>([]);
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    setError(undefined);
    return getLinkedFrom(space, name).then(setRefs, (e) => setError(errorText(e)));
  }, [space, name]);
  useEffect(() => void load(), [load]);
  if (!refs.length && !error) return null;
  return (
    <section className="ms-linked-from" aria-label="Linked from">
      <h3>Linked from</h3>
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {refs.map((r) => {
        const where = docWhere(r.space, r.spacePath, r.doc, space);
        return (
          <Row
            key={`${r.space}:${r.doc}`}
            icons={<Icon name="page" />}
            title={r.space === space ? r.doc : `${r.spacePath}:${r.doc}`}
            onOpen={() => onOpen(r)}
          >
            {leaf(r.doc)}
            {where && <span className="ms-linked-from-where">{where}</span>}
          </Row>
        );
      })}
    </section>
  );
}
