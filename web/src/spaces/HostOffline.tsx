import { Glyph } from "../ui/Icon";
import "./host-offline.css";

const labelOf = (host: string) => `${host} offline`;

/** A space's host is offline: a mark after the space's name, naming the host in its tooltip. */
export function OfflineMark({ host }: { host?: string }) {
  if (!host) return null;
  return (
    <span className="ms-offline" role="img" title={labelOf(host)} aria-label={labelOf(host)}>
      <Glyph name="plugoff" />
    </span>
  );
}

/** A space's host is offline: the chip on the space's header; a long host name is cut short, never "offline". */
export function OfflineChip({ host }: { host?: string }) {
  if (!host) return null;
  return (
    <span className="ms-offline ms-offline-chip" title={labelOf(host)}>
      <Glyph name="plugoff" />
      <span className="ms-offline-host">{host}</span>
      offline
    </span>
  );
}
