import type { RewriteEstimate, RewriteStatus } from "@meatspace/shared";
import type { BranchSummaries } from "./summaries";
import type { SummarizerSetting } from "./summarizer";

export class RewriteRunningError extends Error {}

/** Rewrite summaries, from Admin › Summaries & background work: its estimate, and one rewrite at a time, whose progress `status` gives. */
export class SummaryRewrite {
  private state: RewriteStatus = { running: false, done: 0, total: 0 };

  constructor(
    private readonly summaries: BranchSummaries,
    /** The summarizer's settings, whose model the estimate names. */
    private readonly summarizer: SummarizerSetting,
  ) {}

  async estimate(): Promise<RewriteEstimate> {
    return { model: (await this.summarizer.current()).model, ...this.summaries.rewriteEstimate() };
  }

  status(): RewriteStatus {
    return this.state;
  }

  /** Starts a rewrite, which runs on after this returns; one already running is refused. */
  start(): RewriteStatus {
    if (this.state.running) throw new RewriteRunningError("summaries are already being rewritten");
    this.state = { running: true, done: 0, total: 0 };
    this.summaries
      .rewrite((done, total) => {
        this.state = { running: true, done, total };
      })
      .then(
        () => {
          this.state = { ...this.state, running: false };
        },
        (e: Error) => {
          this.state = { ...this.state, running: false, error: e.message };
        },
      );
    return this.state;
  }
}
