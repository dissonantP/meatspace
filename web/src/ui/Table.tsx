import { type KeyboardEvent, type ReactNode, useState } from "react";
import { Glyph } from "./Icon";
import "./table.css";

export type Column<R> = {
  key: string;
  header?: ReactNode;
  cell: (row: R) => ReactNode;
  /**
   * `slot`: an icon column, `--row-h` wide, whose header and cells are labelled `Icon`s.
   * `main`: the column that gives way when space is short; it ellipsizes.
   * `secondary`: muted, and dropped when the table is narrow.
   * `num`: numbers, right-aligned in figures of one width, so they line up.
   */
  kind?: "slot" | "main" | "secondary" | "num";
  /** Makes the header a button that sorts the rows by this value, highest first. */
  sortValue?: (row: R) => number;
};

const columnClass = (c: { kind?: string }) => c.kind && `ms-tcol-${c.kind}`;

/**
 * A table with aligned columns. With `onOpen`, a row opens something on a click or Enter; `action` adds a
 * trailing slot whose control acts alone, without opening the row. Controls go in `action`: a click
 * anywhere else in the row opens it, so a control in a cell has to stop its own click. Columns with `sortValue` sort the rows when their header is pressed,
 * starting with the `initialSort` column.
 */
export function Table<R>({
  columns,
  rows,
  rowKey,
  onOpen,
  rowLabel,
  action,
  initialSort,
}: {
  columns: Column<R>[];
  rows: R[];
  rowKey: (row: R) => string;
  onOpen?: (row: R) => void;
  /** The row's tooltip and accessible name, e.g. "Edit nightly backup". */
  rowLabel?: (row: R) => string;
  action?: (row: R) => ReactNode;
  initialSort?: string;
}) {
  const [sortKey, setSortKey] = useState(initialSort);
  const value = columns.find((c) => c.key === sortKey)?.sortValue;
  const sorted = value ? [...rows].sort((a, b) => value(b) - value(a)) : rows;
  const openOnEnter = (row: R) => (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.target !== e.currentTarget) return;
    e.preventDefault();
    onOpen?.(row);
  };
  return (
    <div className="ms-table">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                className={columnClass(c)}
                aria-sort={c.sortValue && c.key === sortKey ? "descending" : undefined}
              >
                {c.sortValue ? (
                  <button type="button" className="ms-tsort" onClick={() => setSortKey(c.key)}>
                    {c.key === sortKey && <Glyph name="down" />}
                    {c.header}
                  </button>
                ) : (
                  c.header
                )}
              </th>
            ))}
            {action && <th className="ms-tcol-slot" />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={rowKey(row)}
              className={onOpen && "ms-trow-open"}
              tabIndex={onOpen && 0}
              title={rowLabel?.(row)}
              aria-label={rowLabel?.(row)}
              onClick={onOpen && (() => onOpen(row))}
              onKeyDown={onOpen && openOnEnter(row)}
            >
              {columns.map((c) => (
                <td key={c.key} className={columnClass(c)}>
                  {c.cell(row)}
                </td>
              ))}
              {action && (
                // The action's own click and keys stay out of the row's.
                <td
                  className="ms-tcol-slot"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  {action(row)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
