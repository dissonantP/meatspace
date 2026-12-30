import "./admin.css";
import { FlowEditor } from "../flows/FlowEditor";
import { active, useOverview } from "../overview/overview";
import { goBack, navigate, type Route } from "../route";
import type { Spaces } from "../spaces/spaces";
import { Count } from "../ui/Count";
import { Icon, IconButton } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { Row } from "../ui/Row";
import { ADMIN_SECTIONS } from "./sections";

/**
 * Admin, outside the navigator and spaces: the list of sections beside the open one. On a phone the
 * two take turns: the list first, a section on its own with a back button to the list.
 * `close` leaves Admin for where you were.
 */
export function Admin({
  section: id,
  item,
  spaces,
  close,
}: {
  section?: string;
  /** The workflow open in its editor, which takes the whole of Admin. */
  item?: string;
  spaces: Spaces;
  close: () => void;
}) {
  const phone = usePhone();
  const needs = active(useOverview().value?.needs).length;
  const given = ADMIN_SECTIONS.find((s) => s.id === id);
  // On a wide screen Admin always shows a section: the first when none is named.
  const shown = given ?? (phone ? undefined : ADMIN_SECTIONS[0]);
  // On a phone opening a section is a step Back returns from; beside the list it just switches.
  const open = (to: string) => navigate({ view: "admin", section: to }, { replace: !phone });
  const toList: Route = { view: "admin" };
  if (item && given?.id === "workflows")
    return (
      <FlowEditor
        key={item}
        id={item}
        spaces={spaces}
        onBack={() => goBack({ view: "admin", section: "workflows" })}
        onOpen={(to) => navigate({ view: "admin", section: "workflows", item: to })}
      />
    );
  return (
    <div className="ms-admin" data-show={given ? "section" : "list"}>
      <nav className="ms-admin-list" aria-label="Admin sections">
        <div className="ms-admin-head">
          <IconButton name="back" label="Close admin" className="ghost" onClick={close} />
          <h1>Admin</h1>
        </div>
        {ADMIN_SECTIONS.map((s) => (
          <Row
            key={s.id}
            icons={<Icon name={s.icon} />}
            selected={s === shown}
            onOpen={() => open(s.id)}
            // On a phone the list is where Admin opens, so it says how much Overview has.
            actions={phone && s.id === "overview" && needs > 0 && <Count n={needs} />}
          >
            {s.label}
          </Row>
        ))}
      </nav>
      {shown && (
        <section className="ms-admin-section" aria-labelledby="ms-admin-title">
          <div className="ms-admin-head">
            {phone && (
              <IconButton name="back" label="All admin sections" className="ghost" onClick={() => goBack(toList)} />
            )}
            <h1 id="ms-admin-title">{shown.label}</h1>
          </div>
          {shown.about && <p className="ms-admin-about">{shown.about}</p>}
          <shown.Body spaces={spaces} item={item} />
        </section>
      )}
    </div>
  );
}
