import { Glyph } from "../ui/Icon";
import "./host-offline.css";

/** A space's host that isn't there: offline, or a machine let go so that it can sleep. */
type Away = { host?: string | undefined; asleep?: string | undefined };

function awayOf({ host, asleep }: Away) {
  if (host) return { name: host, word: "offline", icon: "plugoff", kind: "ms-offline" } as const;
  if (asleep) return { name: asleep, word: "asleep", icon: "moon", kind: "ms-offline ms-asleep" } as const;
  return undefined;
}

/** A mark after the space's name, naming the host in its tooltip. */
export function OfflineMark(props: Away) {
  const away = awayOf(props);
  if (!away) return null;
  const label = `${away.name} ${away.word}`;
  return (
    <span className={away.kind} role="img" title={label} aria-label={label}>
      <Glyph name={away.icon} />
    </span>
  );
}

/** The chip on the space's header; a long host name is cut short, never what it says of it. */
export function OfflineChip(props: Away) {
  const away = awayOf(props);
  if (!away) return null;
  return (
    <span className={`${away.kind} ms-offline-chip`} title={`${away.name} ${away.word}`}>
      <Glyph name={away.icon} />
      <span className="ms-offline-host">{away.name}</span>
      {away.word}
    </span>
  );
}
