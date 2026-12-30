// A space of a linked Meatspace that's operated from here goes by both ids, `<link>~<space>`, so the chat and all it
// draws work on it as on one of this Meatspace's own, kept apart in drafts and what's remembered. The requests for it
// go to the other one, through this one (see server/src/linked/operate.ts).

export const linkedId = (link: string, space: string) => `${link}~${space}`;

export const linkedParts = (id: string) => {
  const [link, space] = id.split("~");
  return link && space ? { link, space } : undefined;
};

/** `url`, sent to the linked Meatspace when it's for one of its spaces. */
export const atLink = (url: string) =>
  url.replace(/^\/api\/spaces\/([^/?~]+)~([^/?]+)/, "/api/linked/$1/api/spaces/$2");
