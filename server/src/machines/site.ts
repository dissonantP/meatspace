import { answerOf } from "../site/handlers";
import type { SiteRunner } from "../site/runner";
import { type AnswerLimits, readAnswer } from "./link";
import type { Machines } from "./machines";
import { HandlerAnswer, type HandlerRequest, type Runs } from "./site-api";
import { asHere, errorOf } from "./work-api";

/** What a handler may answer with, and how long it may take. */
const HANDLER: AnswerLimits = { bytes: 64 * 1024 * 1024, ms: 5 * 60_000 };

/** The request's headers a handler on another machine gets: others can hold a login, this app's or that of a proxy in front of it. */
const PASSED_ON = ["accept", "accept-language", "content-type", "user-agent"];

/** The answer's headers a page can use: others say things about the whole of Meatspace, such as to clear its cookies. */
const PASSED_BACK = [
  "cache-control",
  "content-disposition",
  "content-language",
  "content-type",
  "etag",
  "expires",
  "last-modified",
  "location",
  "retry-after",
];

/** Runs for the site in the folder `site` of the space whose folder is `root`, on the machine `machine`, by its client. */
export function machineSite(machines: Machines, machine: string, root: string, site: string): SiteRunner {
  const at = (what: string, name: string) =>
    `/work/site/${what}?${new URLSearchParams({ root, site, name } satisfies Runs)}`;

  async function output(name: string, input?: Uint8Array<ArrayBuffer>) {
    const init = input ? { method: "POST", body: input } : {};
    const res = await machines.fetch(machine, at("command", name), init);
    if (!res.ok) await asHere(readAnswer(res, name));
    return res.body ?? new ReadableStream<Uint8Array>({ start: (out) => out.close() });
  }

  return {
    async handler(name, request, send) {
      const body = new Uint8Array(await request.arrayBuffer());
      const asked: HandlerRequest = {
        url: request.url,
        method: request.method,
        headers: [...request.headers].filter(([k]) => PASSED_ON.includes(k)),
        ...(body.length && { body: Buffer.from(body).toString("base64") }),
      };
      const init = { method: "POST", body: JSON.stringify(asked), signal: request.signal };
      const { messages, answer } = await asHere(
        machines.ask(machine, at("handler", name), HandlerAnswer, init, HANDLER),
      );
      for (const text of messages) await send(text);
      if ("error" in answer) throw errorOf(answer);
      const headers = answer.headers.filter(([k]) => PASSED_BACK.includes(k.toLowerCase()));
      return answerOf({ ...answer, headers, body: new Uint8Array(Buffer.from(answer.body, "base64")) });
    },
    command: (name, input) => output(name, input),
    latestRun: (name) => output(name),
  };
}
