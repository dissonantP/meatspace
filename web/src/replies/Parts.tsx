import { fenced, PARTS, type Part } from "@meatspace/shared";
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
            {details.some(Boolean) && <span>{details.filter(Boolean).join(" · ")}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

function Figure({ value, note, say }: Of<"Figure"> & { say: Say }) {
  return (
    <>
      <div className="ms-part-figure">{say(value)}</div>
      {note && <div>{say(note)}</div>}
    </>
  );
}

function Note({ text, tone, say }: Of<"Note"> & { say: Say }) {
  return (
    <div className="ms-part-note">
      {tone && tone !== "good" && <Glyph name="alert" />}
      <div>{say(text)}</div>
    </div>
  );
}

function Do({ steps, say }: Of<"Do"> & { say: Say }) {
  const shown = steps.map(([words, command]) => (
    <>
      {say(words)}
      {command && say(fenced(command))}
    </>
  ));
  return steps.length === 1 ? (
    <div className="ms-part-todo">{shown[0]}</div>
  ) : (
    <ol className="ms-part-todo">
      {shown.map((step, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: as above
        <li key={i}>{step}</li>
      ))}
    </ol>
  );
}

/** How each part is drawn: one for every definition in shared/src/parts/schema.ts. */
const DRAW: { [N in Part["part"]]: (part: Of<N> & { say: Say }) => ReactNode } = {
  Do,
  // Through the reply's own Markdown, whose code blocks have the button that copies them.
  Code: ({ text, say }) => say(fenced(text)),
  Figure,
  Note,
  List,
  Steps,
  Table,
  Chart,
  Choice,
  Card: ({ parts, say }) => (
    <div className="ms-part-held">
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: as above
        <Tile key={i} part={part} say={say} />
      ))}
    </div>
  ),
};

/** One part with its title. One in a card isn't a tile of its own: the card is the box. */
function Tile({ part, say, on }: { part: Part; say: Say; on?: "board" }) {
  const Draw = DRAW[part.part] as (p: Part & { say: Say }) => ReactNode;
  const tone = "tone" in part ? (part.tone ?? "") : "";
  const title = "title" in part ? part.title : undefined;
  const wide = "wide" in PARTS[part.part] ? " wide" : "";
  return (
    <section className={`${on ? "ms-tile" : "ms-sub"} ms-tile-${part.part.toLowerCase()} ${tone}${wide}`}>
      {title && <h4>{title}</h4>}
      <Draw {...part} say={say} />
    </section>
  );
}

/** A reply's parts, each a tile of one board. The themes (themes.css) are only styles over this markup. */
export function Parts({ parts, say }: { parts: Part[]; say: Say }) {
  return (
    <div className="ms-parts">
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: as above
        <Tile key={i} part={part} say={say} on="board" />
      ))}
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
