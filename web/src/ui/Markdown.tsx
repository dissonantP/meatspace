import { SpaceId } from "@meatspace/shared";
import { type ComponentProps, isValidElement, memo, type ReactNode, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { FILE_PATH } from "../chat/imagePaths";
import { Link } from "../Link";
import { parse } from "../route";
import { IconButton } from "./Icon";
import { type ImageLinks, useImageLinks } from "./imageLinks";
import "./markdown.css";

/**
 * A link to a space (`/s/<spaceId>`) opens it in the App, without a reload and keeping the navigator as it is (one to a space that doesn't exist
 * shows the App's "doesn't exist" state). Other web links, and ones to a page of a space's Site (`/site/<spaceId>/…`, which the server
 * serves), open in a new tab; images show as links. One that's a bare path (relative or absolute, not a known file) or whose address was dropped as unsafe (e.g. `javascript:`)
 * is plain text and does nothing, rather than opening the app itself.
 */
const isSitePage = (href: string) => SpaceId.safeParse(/^\/site\/([^/?#]+)/.exec(href)?.[1]).success;

function Anchor(props: ComponentProps<"a">) {
  const to = props.href?.startsWith("/s/") ? parse(props.href) : undefined;
  if (to?.view === "space")
    return (
      <Link to={to} keepNav>
        {props.children}
      </Link>
    );
  // A path (not a web address, a `#` anchor, a space or a Site page) that isn't a known file would only open the app's own page, or nothing: plain text.
  const dead = props.href && !/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(props.href) && !isSitePage(props.href);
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

type Node = { type: string; value?: string; url?: string; children?: Node[] };

/** What clicking the path `raw` does, if `links` knows it as an image or an existing file. */
const targetOf = (links: ImageLinks, raw: string) => {
  const image = links.pathOf(raw);
  if (image) return { path: image, file: false, open: links.open };
  const file = links.fileOf(raw);
  return file ? { path: file, file: true, open: links.openFile } : undefined;
};

/** Links the image and file paths in plain text (not in code, links or already-linked text) that `links` accepts. */
const linkPaths = (links: ImageLinks) => () => (tree: Node) => {
  const walk = (node: Node) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "text" || !child.value) {
        walk(child);
        return [child];
      }
      const out: Node[] = [];
      let at = 0;
      for (const m of child.value.matchAll(FILE_PATH)) {
        if (!targetOf(links, m[0])) continue;
        if (m.index > at) out.push({ type: "text", value: child.value.slice(at, m.index) });
        out.push({ type: "link", url: MARK + encodeURIComponent(m[0]), children: [{ type: "text", value: m[0] }] });
        at = m.index + m[0].length;
      }
      if (!out.length) return [child];
      if (at < child.value.length) out.push({ type: "text", value: child.value.slice(at) });
      return out;
    });
  };
  walk(tree);
};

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
 * An agent's text (a message, a summary) as markdown (GitHub flavour). Raw HTML in it isn't rendered.
 * Inside an `ImageViewer`, a path to an image in the space's folder (in backticks, a link or plain) opens it,
 * and one to another file that exists there opens it in the Files tab.
 */
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const links = useImageLinks();
  useEffect(() => links?.check(text.match(FILE_PATH) ?? []), [links, text]);
  const [plugins, parts] = useMemo(() => {
    if (!links) return [[remarkGfm], components] as const;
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
    return [[remarkGfm, linkPaths(links)], withImages] as const;
  }, [links]);
  return (
    <div className={className ? `ms-md ${className}` : "ms-md"}>
      <ReactMarkdown remarkPlugins={[...plugins]} components={parts}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
