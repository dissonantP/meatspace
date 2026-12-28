import { useId } from "react";
import { Link } from "../Link";
import { levelName } from "./LevelPicker";
import { useSpaceLevels } from "./spaceLevels";

/** The spaces on the machine that don't have its level, each a way to the space. */
export function OwnLevels({ host }: { host: string }) {
  const title = useId();
  const own = useSpaceLevels().list?.filter((l) => l.host === host);
  if (!own?.length) return null;
  return (
    <section className="ms-own-levels">
      <h3 id={title}>Spaces with their own level</h3>
      <ul aria-labelledby={title}>
        {own.map((l) => (
          <li key={l.spaceId}>
            <Link to={{ view: "space", space: l.spaceId }}>{l.name}</Link>
            <span>{levelName(l.level)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
