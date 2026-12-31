import { navigate, type Route } from "../route";
import type { Space } from "../spaces/spaces";
import { Icon } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { EmptyState } from "../ui/StatePatterns";

const countLabel = (n: number) => `${n} subspace${n === 1 ? "" : "s"}`;

const dot = (s: Space) =>
  s.needsYou ? (
    <NeedsYouMark />
  ) : (
    <span className="ms-icon">
      <StateIndicator state={s.state} dot />
    </span>
  );

type Props = {
  space: Space;
  subspaces: Space[];
  routeTo: (id: string) => Route;
  /** Opens the new-space form with this parent. */
  onNewSpace: (parent: string) => void;
  /** Handed to another Meatspace: nothing is added here. */
  readOnly?: boolean;
};

/**
 * The Subspaces tab as a branch rail: the space, New subspace, a line down from its dot into each child (its
 * state, name and how many subspaces it has; clicking one opens it), or No subspaces.
 */
export function Subspaces({ space, subspaces, routeTo, onNewSpace, readOnly }: Props) {
  return (
    <div className="ms-subspaces">
      <div className="ms-rail-parent">
        <Row icons={dot(space)}>{space.name}</Row>
      </div>
      {!readOnly && (
        <div className="ms-rail-indent">
          <Row icons={<Icon name="plus" />} muted onOpen={() => onNewSpace(space.id)}>
            New subspace
          </Row>
        </div>
      )}
      {subspaces.length ? (
        <ul className="ms-rail" aria-label="Subspaces">
          {subspaces.map((s) => (
            <li key={s.id}>
              <Row
                onOpen={() => navigate(routeTo(s.id))}
                icons={dot(s)}
                actions={
                  s.children.length > 0 && (
                    <span className="ms-subspaces-count" title={countLabel(s.children.length)}>
                      {s.children.length}
                    </span>
                  )
                }
              >
                {s.name}
              </Row>
            </li>
          ))}
        </ul>
      ) : (
        <div className="ms-rail-indent">
          <EmptyState label="No subspaces" />
        </div>
      )}
    </div>
  );
}
