import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { writeJsonFile } from "./json-file";

/** What's being done now, in a JSON file: whatever is there at a start was cut off by the stop before it. */
export class JobFile<T extends { id: string }> {
  private jobs: T[];
  /** What the stop before this start cut off. */
  readonly cutOff: readonly T[];

  constructor(
    private readonly file: string,
    schema: z.ZodType<T>,
  ) {
    this.jobs = existsSync(file) ? z.array(schema).parse(JSON.parse(readFileSync(file, "utf8"))) : [];
    this.cutOff = this.jobs;
  }

  /** Adds the job, or replaces the one with its id. */
  put(job: T) {
    this.save([...this.jobs.filter((j) => j.id !== job.id), job]);
  }

  remove(id: string) {
    if (this.jobs.some((j) => j.id === id)) this.save(this.jobs.filter((j) => j.id !== id));
  }

  private save(jobs: T[]) {
    writeJsonFile(this.file, jobs);
    this.jobs = jobs;
  }
}
