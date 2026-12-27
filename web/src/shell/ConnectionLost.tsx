import type { RestartWaiting } from "@meatspace/shared";
import { Fragment } from "react";
import { Link } from "../Link";
import type { Route } from "../route";
import { Glyph } from "../ui/Icon";
import { clock } from "../ui/time";
import { reloadNow, type ServerNotice } from "./serverNotice";

/**
 * A notice under the top bar while the server restarts, waits to, is on hold, or can't be reached (see useServerNotice); it goes by
 * itself. It takes a row of its own, so it covers nothing.
 */
export function ConnectionLost({
  notice,
  routeTo,
}: {
  notice: ServerNotice | undefined;
  routeTo: (space: string) => Route;
}) {
  if (!notice) return null;
  if ("working" in notice) return <Waiting {...notice} routeTo={routeTo} />;
  return (
    <div className="ms-server-notice" data-lost={notice.lost} role={notice.lost ? "alert" : "status"}>
      <Glyph name={notice.lost ? "plugoff" : notice.hold ? "pause" : "clock"} />
      <span>{notice.text}</span>
      {notice.reload && (
        <button type="button" onClick={reloadNow}>
          Reload
        </button>
      )}
    </div>
  );
}

/** Which spaces a restart still waits for, each a link, and when the deploy goes ahead anyway. */
function Waiting({ until, working, routeTo }: RestartWaiting & { routeTo: (space: string) => Route }) {
  return (
    <div className="ms-server-notice" role="status">
      <Glyph name="clock" />
      <span>
        Meatspace restarts once these finish, or soon after{" "}
        <span className="ms-server-notice-time">{clock(new Date(until))}</span>:{" "}
        {working.map(({ spaceId, name }, i) => (
          <Fragment key={spaceId ?? name}>
            {i > 0 && ", "}
            {spaceId ? <Link to={routeTo(spaceId)}>{name}</Link> : name}
          </Fragment>
        ))}
      </span>
    </div>
  );
}
