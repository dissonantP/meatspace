import { goBack } from "../route";
import { IconButton } from "../ui/Icon";
import "./admin.css";

/** The head of one thing's own page (a machine's, a link's): back to its list, and its name. */
export function PageHead({ title, section, list }: { title: string; section: string; list: string }) {
  return (
    <div className="ms-admin-head">
      <IconButton name="back" label={list} className="ghost" onClick={() => goBack({ view: "admin", section })} />
      <h1 id="ms-admin-title">{title}</h1>
    </div>
  );
}
