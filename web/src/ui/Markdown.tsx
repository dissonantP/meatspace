import { type ComponentProps, isValidElement, memo, type ReactNode, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { IMAGE_PATH } from "../chat/imagePaths";
import { Link } from "../Link";
import { parse } from "../route";
import { IconButton } from "./Icon";
import { type ImageLinks, useImageLinks } from "./imageLinks";
import "./markdown.css";

/**
 * A link to a space (`/s/<spaceId>`) opens it in the App, without a reload and keeping the navigator as it is (one to a space that doesn't exist
 * shows the App's "doesn't exist" state). Other links leave the app in a new tab; images show as links. One whose address was dropped as unsafe (e.g. `javascript:`)
 * is plain text and does nothing, rather than opening the app itself.
 */
function Anchor(props: ComponentProps<"a">) {
  const to = props.href?.startsWith("/s/") ? parse(props.href) : undefined;
  if (to?.view === "space")
    return (
      <Link to={to} keepNav>
        {props.children}
      </Link>
    );
  return props.href ? <a {...props} target="_blank" rel="noreferrer" /> : <span>{props.children}</span>;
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
function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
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

/** Links the image paths in plain text (not in code, links or already-linked text) that `links` accepts. */
const linkImagePaths = (links: ImageLinks) => () => (tree: Node) => {
  const walk = (node: Node) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "text" || !child.value) {
        walk(child);
        return [child];
      }
      const out: Node[] = [];
      let at = 0;
      for (const m of child.value.matchAll(IMAGE_PATH)) {
        if (!links.pathOf(m[0])) continue;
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

/** The button that opens an image in the pop-up. */
function ImageButton({ links, path, children }: { links: ImageLinks; path: string; children: ReactNode }) {
  return (
    <button type="button" className="ms-imagelink" title={path} onClick={() => links.open(path)}>
      {children}
    </button>
  );
}

/**
 * An agent's text (a message, a summary) as markdown (GitHub flavour). Raw HTML in it isn't rendered.
 * Inside an `ImageViewer`, a path to an image in the space's folder (in backticks, a link or plain) opens it.
 */
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const links = useImageLinks();
  const [plugins, parts] = useMemo(() => {
    if (!links) return [[remarkGfm], components] as const;
    const withImages: Components = {
      ...components,
      a: ({ node: _, ...props }) => {
        const href = props.href ?? "";
        const path = href.startsWith(MARK)
          ? links.pathOf(decodeURIComponent(href.slice(MARK.length)))
          : links.pathOf(href);
        if (path)
          return (
            <ImageButton links={links} path={path}>
              {props.children}
            </ImageButton>
          );
        return <Anchor {...props} />;
      },
      code: ({ node: _, ...props }) => {
        const path = !props.className ? links.pathOf(textOf(props.children)) : undefined;
        const code = <code {...props} />;
        return path ? (
          <ImageButton links={links} path={path}>
            {code}
          </ImageButton>
        ) : (
          code
        );
      },
      img: ({ src, alt }) => {
        const path = typeof src === "string" ? links.pathOf(src) : undefined;
        if (path)
          return (
            <ImageButton links={links} path={path}>
              {alt || src}
            </ImageButton>
          );
        return <ImageAsLink src={src} alt={alt} />;
      },
    };
    return [[remarkGfm, linkImagePaths(links)], withImages] as const;
  }, [links]);
  return (
    <div className={className ? `ms-md ${className}` : "ms-md"}>
      <ReactMarkdown remarkPlugins={[...plugins]} components={parts}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
