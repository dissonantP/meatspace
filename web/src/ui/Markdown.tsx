import { type Part, readParts, segments } from "@meatspace/shared";
import type { Element, ElementContent, Root, RootContent } from "hast";
import {
  Component,
  type ComponentProps,
  createContext,
  isValidElement,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { FILE_PATH } from "../chat/imagePaths";
import { Link } from "../Link";
import { Parts, PartsComing } from "../replies/Parts";
import { appRoute, siteRoute } from "../route";
import { boxHandlers, remarkBoxMarkdown } from "./boxMarkdown";
import { IconButton } from "./Icon";
import { type ImageLinks, useImageLinks } from "./imageLinks";
import { rehypeKnownTags, rehypeLinks, rehypeShallow, rehypeStyles, SCHEMA, styledText } from "./styled";
import "./markdown.css";

/**
 * A link to a page of a space's Site (`/site/<spaceId>/…`) opens the space on its Site tab, on that page. One to a space (`/s/<spaceId>`) opens it in the App, without a reload and keeping the navigator as it is (one to a space that doesn't exist
 * shows the App's "doesn't exist" state), and so does one to the tracker (`/tracker`, `/tracker/<spaceId>`). Other web links open in a new tab; images show as links. One that's a bare path (relative or absolute, not a known file) or whose address was dropped as unsafe (e.g. `javascript:`)
 * is plain text and does nothing, rather than opening the app itself.
 */
function Anchor(props: ComponentProps<"a">) {
  const to = appRoute(props.href ?? "") ?? siteRoute(props.href ?? "");
  if (to?.view === "space" || to?.view === "tracker")
    return (
      <Link to={to} keepNav>
        {props.children}
      </Link>
    );
  // A path (not a web address, a `#` anchor, a space, the tracker or a Site page) that isn't a known file would only open the app's own page, or nothing: plain text.
  const dead = props.href && !/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(props.href);
  return props.href && !dead ? <a {...props} target="_blank" rel="noreferrer" /> : <span>{props.children}</span>;
}

/**
 * A link in text from another Meatspace: only a web address is followed, in a new tab. Anything else would be read as
 * a place in this one, so it's plain text.
 */
function ForeignAnchor({ href, children }: ComponentProps<"a">) {
  return href && /^https?:\/\//i.test(href) ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

// An image is a link to it, so an agent's text can't make the browser fetch an address by itself.
function ImageAsLink({ src, alt }: ComponentProps<"img">) {
  return typeof src === "string" && src ? (
    <a href={src} target="_blank" rel="noreferrer">
      {alt || src}
    </a>
  ) : (
    <span>{alt}</span>
  );
}

const textOf = (node: ReactNode): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(textOf).join("")
      : isValidElement<{ children?: ReactNode }>(node)
        ? textOf(node.props.children)
        : "";

/** A code block with a button that copies its text. */
export function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="ms-md-code">
      <pre {...props}>{children}</pre>
      <IconButton
        name={copied ? "check" : "copy"}
        label={copied ? "Copied" : "Copy"}
        className="ghost"
        onClick={() =>
          void navigator.clipboard?.writeText(textOf(children).replace(/\n$/, "")).then(() => setCopied(true))
        }
      />
    </div>
  );
}

const components: Components = {
  pre: ({ node: _, ...props }) => <CodeBlock {...props} />,
  a: ({ node: _, ...props }) => <Anchor {...props} />,
  img: ({ node: _, ...props }) => <ImageAsLink {...props} />,
};

const foreignComponents: Components = {
  ...components,
  a: ({ node: _, ...props }) => <ForeignAnchor {...props} />,
  img: ({ src, alt }) => <ForeignAnchor href={typeof src === "string" ? src : ""}>{alt || String(src)}</ForeignAnchor>,
};

const MARK = "#ms-image=";

/** What clicking the path `raw` does, if `links` knows it as an image or an existing file. */
const targetOf = (links: ImageLinks, raw: string) => {
  const image = links.pathOf(raw);
  if (image) return { path: image, file: false, open: links.open };
  const file = links.fileOf(raw);
  return file ? { path: file, file: true, open: links.openFile } : undefined;
};

/** Links the image and file paths in plain text (not in code or links) that `links` accepts. */
const linkPaths = (links: ImageLinks) => () => (tree: Root) => {
  const inText = (value: string): ElementContent[] => {
    const out: ElementContent[] = [];
    let at = 0;
    for (const m of value.matchAll(FILE_PATH)) {
      if (!targetOf(links, m[0])) continue;
      if (m.index > at) out.push({ type: "text", value: value.slice(at, m.index) });
      const href = MARK + encodeURIComponent(m[0]);
      out.push({ type: "element", tagName: "a", properties: { href }, children: [{ type: "text", value: m[0] }] });
      at = m.index + m[0].length;
    }
    if (at < value.length) out.push({ type: "text", value: value.slice(at) });
    return out;
  };
  const walk = (node: Root | Element) => {
    if (node.type === "element" && ["a", "code", "pre"].includes(node.tagName)) return;
    node.children = (node.children as RootContent[]).flatMap((child): RootContent[] => {
      if (child.type === "text") return inText(child.value);
      if (child.type === "element") walk(child);
      return [child];
    }) as ElementContent[];
  };
  walk(tree);
};

/** Set around what's drawn of another Meatspace's: all the Markdown in it is foreign. */
export const ForeignText = createContext(false);

/** Shows the text as it was written if it can't be drawn, so no message can take the App down with it. */
class Drawn extends Component<{ text: string; children: ReactNode }, { failed?: boolean; text?: string }> {
  override state: { failed?: boolean; text?: string } = {};
  static getDerivedStateFromError = () => ({ failed: true });
  static getDerivedStateFromProps = ({ text }: { text: string }, state: { text?: string }) =>
    state.text === text ? null : { text, failed: false };
  override render() {
    return this.state.failed ? <div className="ms-md-plain">{this.props.text}</div> : this.props.children;
  }
}

const REMARK = [remarkGfm];
const STYLED_REMARK = [remarkGfm, remarkBoxMarkdown];
const BOX = { handlers: boxHandlers } as Options["remarkRehypeOptions"];
type Plugins = NonNullable<Options["rehypePlugins"]>;
const STYLED: Plugins = [rehypeKnownTags, rehypeRaw, [rehypeSanitize, SCHEMA], rehypeLinks, rehypeStyles];

/** The button that opens an image in the pop-up, or a file in the Files tab. */
function PathButton({ target, children }: { target: NonNullable<ReturnType<typeof targetOf>>; children: ReactNode }) {
  return (
    <button
      type="button"
      className={target.file ? "ms-imagelink file" : "ms-imagelink"}
      title={target.path}
      onClick={() => target.open(target.path)}
    >
      {children}
    </button>
  );
}

/** What a reply is drawn from: Markdown, and blocks of parts (none yet while one is still coming in). */
type Piece = { markdown: string } | { parts: Part[] | undefined };

function piecesOf(reply: string, streaming: boolean): Piece[] {
  if (!reply.includes("openui")) return [{ markdown: reply }];
  return segments(reply).map((s) => {
    if ("text" in s) return { markdown: s.text };
    if (streaming && !s.closed) return { parts: undefined };
    const parts = readParts(s.source);
    // One that can't be read stays the code block it is.
    return parts ? { parts } : { markdown: s.fence };
  });
}

/**
 * An agent's text (a message, a summary) as markdown (GitHub flavour). With `styled`, a chat reply's, the HTML and
 * inline CSS in it are rendered too, within limits (./styled.ts), and its `openui` blocks as ready-made parts (../replies); otherwise raw HTML shows as text. `streaming`: more
 * of it is still coming in.
 * Inside an `ImageViewer`, a path to an image in the space's folder (in backticks, a link or plain) opens it,
 * and one to another file that exists there opens it in the Files tab.
 */
export const Markdown = memo(function Markdown({
  text,
  className,
  styled,
  streaming = false,
  foreign: said = false,
}: {
  text: string;
  className?: string;
  styled?: boolean;
  streaming?: boolean;
  /** It's from another Meatspace: its links aren't resolved here. */
  foreign?: boolean;
}) {
  const foreign = useContext(ForeignText) || said;
  const links = useImageLinks();
  useEffect(() => links?.check(text.match(FILE_PATH) ?? []), [links, text]);
  const [plugins, parts] = useMemo(() => {
    const base = foreign ? foreignComponents : components;
    if (!links) return [[], base] as const;
    const OtherLink = foreign ? ForeignAnchor : Anchor;
    const withImages: Components = {
      ...base,
      a: ({ node: _, ...props }) => {
        const href = props.href ?? "";
        const target = targetOf(links, href.startsWith(MARK) ? decodeURIComponent(href.slice(MARK.length)) : href);
        return target ? <PathButton target={target}>{props.children}</PathButton> : <OtherLink {...props} />;
      },
      code: ({ node: _, ...props }) => {
        const target = !props.className ? targetOf(links, textOf(props.children)) : undefined;
        const code = <code {...props} />;
        return target ? <PathButton target={target}>{code}</PathButton> : code;
      },
      img: ({ src, alt }) => {
        const target = typeof src === "string" ? targetOf(links, src) : undefined;
        if (target) return <PathButton target={target}>{alt || src}</PathButton>;
        if (!foreign) return <ImageAsLink src={src} alt={alt} />;
        return <ForeignAnchor href={typeof src === "string" ? src : ""}>{alt || String(src)}</ForeignAnchor>;
      },
    };
    return [[linkPaths(links)], withImages] as const;
  }, [links, foreign]);
  // Only an agent's chat reply has ready-made parts.
  const pieces = styled ? piecesOf(text, streaming) : [{ markdown: text }];
  const drawn = pieces.map((piece) =>
    "markdown" in piece
      ? { ...piece, ...(styled ? styledText(piece.markdown, streaming) : { shown: piece.markdown, html: false }) }
      : piece,
  );
  const classes = ["ms-md", drawn.some((p) => "html" in p && p.html) && "ms-say", className].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      <Drawn text={text}>
        {drawn.map((piece, i) => {
          if ("parts" in piece)
            return piece.parts ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: a reply's pieces never move
              <Parts key={i} parts={piece.parts} say={(said) => <Markdown text={said} foreign={foreign} />} />
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <PartsComing key={i} />
            );
          return (
            <ReactMarkdown
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              key={i}
              remarkPlugins={piece.html ? STYLED_REMARK : REMARK}
              remarkRehypeOptions={piece.html ? BOX : undefined}
              rehypePlugins={[...(piece.html ? STYLED : []), rehypeShallow, ...plugins]}
              components={parts}
            >
              {piece.shown}
            </ReactMarkdown>
          );
        })}
      </Drawn>
    </div>
  );
});
