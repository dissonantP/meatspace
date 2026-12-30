import type { ReactNode } from "react";
import { Row, type RowProps } from "../ui/Row";
import "./admin.css";

type Props = Omit<RowProps, "children"> & {
  name: ReactNode;
  /** A muted description under the name. */
  detail?: ReactNode;
  /** More of the description's class, e.g. that it's an error's text. */
  detailClass?: string | undefined;
  /** In the status column, before the actions. */
  status?: ReactNode;
};

/** A row of an Admin list: name and description, then status, then actions. */
export function ListRow({ name, detail, detailClass, status, actions, ...row }: Props) {
  return (
    <Row
      {...row}
      actions={
        <>
          {status && <span className="ms-item-status">{status}</span>}
          {actions && <span className="ms-item-actions">{actions}</span>}
        </>
      }
    >
      <span className="ms-item-name">{name}</span>{" "}
      {detail && <span className={detailClass ? `ms-item-detail ${detailClass}` : "ms-item-detail"}>{detail}</span>}
    </Row>
  );
}
