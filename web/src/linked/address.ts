// A space of a linked Meatspace that's operated from here goes by both ids, `<link>~<space>`, so the chat and all it
// draws work on it as on one of this Meatspace's own, kept apart in drafts and what's remembered. The requests for it
// go to the other one, through this one (see server/src/linked/operate.ts).

export const linkedId = (link: string, space: string) => `${link}~${space}`;

export const linkedParts = (id: string) => {
  const [link, space] = id.split("~");
  return link && space ? { link, space } : undefined;
};

/** A part of a path that a browser takes as a step up or none at all, however its dots are written. */
const STEP = /\/(\.|%2e){1,2}(\/|$)/i;

/**
 * `url`, sent to the linked Meatspace when it's for one of its spaces. Names from there are in it, so one that would
 * step out of its address, to this Meatspace's own API, is asked of nothing instead.
 */
export const atLink = (url: string) => {
  const to = url.replace(/^\/api\/spaces\/([^/?~]+)~([^/?]+)/, "/api/linked/$1/api/spaces/$2");
  return to !== url ? kept(to) : to;
};

const kept = (to: string) => (STEP.test(to.split("?")[0] as string) ? "/api/linked/unaddressable" : to);

/** `path` of the linked Meatspace's own API (after its `/api/`), for what isn't under a space's path. */
export const atOther = (link: string, path: string) => kept(`/api/linked/${encodeURIComponent(link)}/api/${path}`);
