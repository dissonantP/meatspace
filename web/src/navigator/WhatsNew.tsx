import type { WhatsNewReason } from "@meatspace/shared";
import { useState } from "react";
import { isBlocked, WaitingCard } from "../chat/Waiting";
import { OfflineMark } from "../spaces/HostOffline";
import type { Space, Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row } from "../ui/Row";
import { STATE_WORDS, StateIndicator } from "../ui/State";
import { EmptyState } from "../ui/StatePatterns";

const REASON_WORDS: Record<WhatsNewReason, string> = {
  blocked: STATE_WORDS.blocked,
  crashed: STATE_WORDS.crashed,
  new_updates: STATE_WORDS.new,
};

/** Where a space is: its parents below Home, or Home for one at the top. Home itself is nowhere. */
function whereIs(s: Space, data: Spaces) {
  const [home, ...below] = data.ancestorsOf(s);
  return home && (below.map((a) => a.name).join(" / ") || home.name);
}

/**
 * What's new mode: every space that's blocked, crashed or has new updates, each saying why and where it is.
 * Every space opens on its Chat tab. A blocked space's chevron opens the card to answer
 * it on, under its row; answered, it leaves the list.
 */
export function WhatsNew({
  data,
  open,
  openSpace,
}: {
  data: Spaces;
  open?: string;
  openSpace: (s: Space, tab?: string) => void;
}) {
  const [answering, setAnswering] = useState<string>();
  return (
    <div className="ms-nav-list">
      {!data.whatsNew.length && <EmptyState label="Nothing new" />}
      {data.whatsNew.map((s) => {
        const where = whereIs(s, data);
        const blocked = isBlocked(s) ? s : undefined;
        // By the request, so a space that's answered and blocked again starts closed.
        const expanded = !!blocked && answering === blocked.waiting.requestId;
        return (
          <div key={s.id} className="ms-wn-entry">
            <Row
              selected={s.id === open}
              onOpen={() => openSpace(s, "chat")}
              icons={
                <>
                  {blocked ? (
                    <IconButton
                      name={expanded ? "down" : "right"}
                      label={`${expanded ? "Hide" : "Answer"} ${s.name}`}
                      aria-expanded={expanded}
                      className="ghost"
                      onClick={() => setAnswering(expanded ? undefined : blocked.waiting.requestId)}
                    />
                  ) : (
                    <span className="ms-icon" />
                  )}
                  <span className="ms-icon">
                    <StateIndicator state={s.state} dot />
                  </span>
                  {s.needsYou && <NeedsYouMark />}
                </>
              }
              actions={
                <>
                  <OfflineMark host={s.offlineHost} />
                  <span className="ms-wn-why">
                    {REASON_WORDS[s.reason]}
                    {where && <span className="ms-wn-where">{` · ${where}`}</span>}
                  </span>
                </>
              }
            >
              {s.name}
            </Row>
            {expanded && (
              <div className="ms-wn-answer">
                <WaitingCard space={blocked} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
