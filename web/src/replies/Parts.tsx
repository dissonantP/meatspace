import type { Part } from "@meatspace/shared";
import { type CSSProperties, type ReactNode, useState } from "react";
import { Glyph } from "../ui/Icon";
import { useChoice } from "./draft";
import "./parts.css";
import "./themes.css";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/playfair-display";
import "@fontsource/silkscreen";
import "./custom.css";

/** How a part's string is shown: as Markdown, links and all, by the chat's own rules. */
type Say = (text: string) => ReactNode;
type Of<N extends Part["part"]> = Extract<Part, { part: N }>;
type Rows = Of<"List">["rows"];

/** A share in percent, for the stylesheet to draw as a bar, or as a theme likes. */
const share = (v: number) => ({ "--v": Math.round(v * 10) / 10 }) as CSSProperties;

function Mark({ state }: { state: Rows[number][2] }) {
  return (
    <span className={`ms-part-mark ${state}`} title={state}>
      {state === "done" || state === "ok" ? <Glyph name="check" /> : state === "bad" ? <Glyph name="x" /> : <i />}
      <span className="ms-part-spoken">{state}</span>
    </span>
  );
}

/** A list, not a table: each item's label and detail run on as one text, after its mark if it has a state. */
function List({ rows, say }: { rows: Rows; say: Say }) {
  const marked = rows.some((r) => r[2]);
  return (
    <ul className={marked ? "ms-part-list marked" : "ms-part-list"}>
      {rows.map(([label, detail, state], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a reply's rows never move
        <li key={i} className={state}>
          {state && <Mark state={state} />}
          <div className="ms-part-label">{say(label)}</div>{" "}
          {detail && <div className="ms-part-detail">{say(detail)}</div>}
        </li>
      ))}
    </ul>
  );
}

function Steps({ rows, say }: { rows: Rows; say: Say }) {
  const done = rows.filter((r) => r[2] === "done").length;
  return (
    <>
      <div
        className="ms-part-steps"
        role="img"
        aria-label={`${done} of ${rows.length} done`}
        style={share((done / rows.length) * 100)}
      >
        {rows.map(([, , state], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <i key={i} className={state} />
        ))}
      </div>
      <List rows={rows} say={say} />
    </>
  );
}

/** A cell's number, if it starts with one, give or take a currency sign and thousands commas. */
const numberIn = (cell: string) =>
  // Not a date or a range, which all start with the same year or digit.
  /\d-\d/.test(cell) ? Number.NaN : Number.parseFloat(cell.replace(/^[^\d.-]+|,/g, ""));
const byCell = (a: string, b: string) => {
  const [x, y] = [numberIn(a), numberIn(b)];
  return Number.isNaN(x) || Number.isNaN(y) ? a.localeCompare(b, undefined, { numeric: true }) : x - y;
};

function Table({ columns, rows, pick, say }: Of<"Table"> & { say: Say }) {
  const [sort, setSort] = useState<{ by: number; down: boolean }>();
  const shown = sort
    ? [...rows].sort((a, b) => byCell(a[sort.by] ?? "", b[sort.by] ?? "") * (sort.down ? -1 : 1))
    : rows;
  return (
    <div className="ms-part-scroll">
      <table className="ms-part-table">
        <thead>
          <tr>
            {columns.map((column, i) => (
              <th
                // biome-ignore lint/suspicious/noArrayIndexKey: as above
                key={i}
                aria-sort={sort?.by !== i ? undefined : sort.down ? "descending" : "ascending"}
              >
                <button type="button" onClick={() => setSort({ by: i, down: sort?.by === i && !sort.down })}>
                  {column || "Name"}
                  {sort?.by === i && <Glyph name={sort.down ? "down" : "up"} />}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={rows.indexOf(row)} className={row[0] === pick ? "pick" : undefined}>
              {columns.map((_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: as above
                <td key={i} data-column={columns[i]}>
                  {say(row[i] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Chart({ kind, labels, values, unit, pick }: Of<"Chart">) {
  const points = labels.flatMap((label, i) => {
    const value = values[i];
    return value === undefined ? [] : [{ label, value }];
  });
  const max = Math.max(...points.map((p) => p.value)) || 1;
  const shown = (value: number) => `${value.toLocaleString()}${unit ? ` ${unit}` : ""}`;
  if (kind === "line" && points.length > 1) {
    const at = points.map((p, i) => `${(i / (points.length - 1)) * 100},${100 - (p.value / max) * 100}`);
    return (
      <figure className="ms-part-line">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={at.join(" ")} />
        </svg>
        <ol>
          {points.map((p, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: as above
            <li key={i} className={p.label === pick ? "pick" : undefined}>
              <span>{p.label}</span>
              <b>{shown(p.value)}</b>
            </li>
          ))}
        </ol>
      </figure>
    );
  }
  return (
    <table className="ms-part-bars">
      <tbody>
        {points.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <tr key={i} className={p.label === pick ? "pick" : undefined}>
            <th scope="row">{p.label}</th>
            <td>
              <i className="ms-part-share" style={share((p.value / max) * 100)} />
            </td>
            <td className="ms-part-end">{shown(p.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Choice({ question, options, pick }: Of<"Choice">) {
  const names = options.map(([name = ""]) => name);
  const choice = useChoice(names);
  return (
    <>
      <h4>{question}</h4>
      <div className="ms-part-options">
        {options.map(([name = "", ...details], i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: as above
            key={i}
            type="button"
            className="ms-part-option"
            aria-pressed={choice.chosen(name)}
            disabled={!choice.pick}
            onClick={() => choice.pick?.(name)}
          >
            {/* The name as written, so what's on the button is what lands in the message box. */}
            <b>{name}</b>
            {name === pick && <em>My pick</em>}
            {details.filter(Boolean).map((d, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <span key={j}>{d}</span>
            ))}
          </button>
        ))}
      </div>
    </>
  );
}

const WIDE = new Set<Part["part"]>(["Table", "Choice"]);

function Body({ part, say }: { part: Part; say: Say }) {
  switch (part.part) {
    case "Figure":
      return (
        <>
          <div className="ms-part-figure">{say(part.value)}</div>
          {part.note && <div>{say(part.note)}</div>}
        </>
      );
    case "Note":
      return (
        <div className="ms-part-note">
          {part.tone && part.tone !== "good" && <Glyph name="alert" />}
          <div>{say(part.text)}</div>
        </div>
      );
    case "List":
      return <List rows={part.rows} say={say} />;
    case "Steps":
      return <Steps rows={part.rows} say={say} />;
    case "Table":
      return <Table {...part} say={say} />;
    case "Chart":
      return <Chart {...part} />;
    case "Choice":
      return <Choice {...part} />;
  }
}

/** A reply's ready-made parts, each a tile of one board. The themes (themes.css) are only styles over this markup. */
export function Parts({ parts, say }: { parts: Part[]; say: Say }) {
  return (
    <div className="ms-parts">
      {parts.map((part, i) => {
        const tone = "tone" in part ? (part.tone ?? "") : "";
        const title = "title" in part ? part.title : undefined;
        return (
          <section
            // biome-ignore lint/suspicious/noArrayIndexKey: as above
            key={i}
            className={`ms-tile ms-tile-${part.part.toLowerCase()} ${tone}${WIDE.has(part.part) ? " wide" : ""}`}
          >
            {title && <h4>{title}</h4>}
            <Body part={part} say={say} />
          </section>
        );
      })}
    </div>
  );
}

/** What stands where parts will be, while their block is still coming in. */
export function PartsComing() {
  return (
    <div className="ms-parts">
      <section className="ms-tile ms-part-coming" role="status">
        Drawing…
      </section>
    </div>
  );
}
