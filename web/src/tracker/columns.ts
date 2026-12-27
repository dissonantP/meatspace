/** The board's columns, each with a name short enough for a narrow one. */
export const COLUMNS = [
  { list: "blocked", label: "Blocked on you", short: "Blocked" },
  { list: "open", label: "Open", short: "Open" },
  { list: "queued", label: "Queued", short: "Queued" },
  { list: "sleeping", label: "Sleeping", short: "Sleeping" },
  { list: "done", label: "Done, last day", short: "Done" },
] as const;
