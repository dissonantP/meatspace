import type { Element, ElementContent, Root, RootContent } from "hast";
import {
  Component,
  type ComponentProps,
  isValidElement,
  memo,
  type ReactNode,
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

/**
 * An agent's text (a message, a summary) as markdown (GitHub flavour). With `styled`, a chat reply's, the HTML and
 * inline CSS in it are rendered too, within limits (./styled.ts); otherwise raw HTML shows as text. `streaming`: more
 * of it is still coming in. `lead` is put before the text, outside what the text can style.
 * Inside an `ImageViewer`, a path to an image in the space's folder (in backticks, a link or plain) opens it,
 * and one to another file that exists there opens it in the Files tab.
 */
export const Markdown = memo(function Markdown({
  text,
  className,
  lead,
  styled,
  streaming = false,
}: {
  text: string;
  className?: string;
  lead?: ReactNode;
  styled?: boolean;
  streaming?: boolean;
}) {
  const links = useImageLinks();
  useEffect(() => links?.check(text.match(FILE_PATH) ?? []), [links, text]);
  const [plugins, parts] = useMemo(() => {
    if (!links) return [[], components] as const;
    const withImages: Components = {
      ...components,
      a: ({ node: _, ...props }) => {
        const href = props.href ?? "";
        const target = targetOf(links, href.startsWith(MARK) ? decodeURIComponent(href.slice(MARK.length)) : href);
        return target ? <PathButton target={target}>{props.children}</PathButton> : <Anchor {...props} />;
      },
      code: ({ node: _, ...props }) => {
        const target = !props.className ? targetOf(links, textOf(props.children)) : undefined;
        const code = <code {...props} />;
        return target ? <PathButton target={target}>{code}</PathButton> : code;
      },
      img: ({ src, alt }) => {
        const target = typeof src === "string" ? targetOf(links, src) : undefined;
        return target ? <PathButton target={target}>{alt || src}</PathButton> : <ImageAsLink src={src} alt={alt} />;
      },
    };
    return [[linkPaths(links)], withImages] as const;
  }, [links]);
  const { shown, html } = styled ? styledText(text, streaming) : { shown: text, html: false };
  const classes = ["ms-md", html && "ms-say", className].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      {lead}
      <Drawn text={text}>
        <ReactMarkdown
          remarkPlugins={html ? STYLED_REMARK : REMARK}
          remarkRehypeOptions={html ? BOX : undefined}
          rehypePlugins={[...(html ? STYLED : []), rehypeShallow, ...plugins]}
          components={parts}
        >
          {shown}
        </ReactMarkdown>
      </Drawn>
    </div>
  );
});
