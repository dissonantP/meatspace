let tell: (target: number, running: boolean) => void = () => undefined;

/**
 * Has `watcher` hear of every process that runs for a Site as it starts and ends, by what `process.kill` ends it with: its
 * id, or its group's as a negative number. Whoever started this process can then end them if it's gone too suddenly to.
 */
export const watchProcesses = (watcher: typeof tell) => {
  tell = watcher;
};

export const started = (target: number | undefined) => target && tell(target, true);
export const ended = (target: number | undefined) => target && tell(target, false);
