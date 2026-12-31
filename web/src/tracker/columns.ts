/** The board's columns, each with a name short enough for a narrow one. */
export const COLUMNS = [
  { list: "blocked", label: "Blocked on you", short: "Blocked" },
  { list: "running", label: "Running", short: "Running" },
  { list: "queued", label: "Queued", short: "Queued" },
  { list: "sleeping", label: "Sleeping", short: "Sleeping" },
  { list: "done", label: "Done, last day", short: "Done" },
] as const;

export type ColumnList = (typeof COLUMNS)[number]["list"];
