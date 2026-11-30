import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import "./color-picker.css";

type Hsv = [h: number, s: number, v: number];

/** `#rrggbb` as hue 0–360, saturation and value 0–1; an invalid one is black. */
export function hexToHsv(hex: string): Hsv {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!n) return [0, 0, 0];
  const ch = (i: number) => Number.parseInt(n.slice(i, i + 2), 16) / 255;
  const [r, g, b] = [ch(0), ch(2), ch(4)] as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max === 0 ? 0 : d / max, max];
}

export function hsvToHex([h, s, v]: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return `#${[f(5), f(3), f(1)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

const clamp = (n: number, max = 1) => Math.max(0, Math.min(max, n));

/** Drags inside the box the pointer went down in, reporting its position as fractions 0–1 (x, y from the top). */
function drag(e: PointerEvent<HTMLElement>, move: (x: number, y: number) => void, end: () => void) {
  const box = e.currentTarget;
  box.setPointerCapture(e.pointerId);
  const at = (ev: PointerEvent<HTMLElement> | globalThis.PointerEvent) => {
    const r = box.getBoundingClientRect();
    move(clamp((ev.clientX - r.left) / r.width), clamp((ev.clientY - r.top) / r.height));
  };
  at(e);
  const onMove = (ev: globalThis.PointerEvent) => at(ev);
  const up = () => {
    box.removeEventListener("pointermove", onMove);
    box.removeEventListener("pointerup", up);
    box.removeEventListener("pointercancel", up);
    end();
  };
  box.addEventListener("pointermove", onMove);
  box.addEventListener("pointerup", up);
  box.addEventListener("pointercancel", up);
}

/**
 * A color picker shown as it is: a saturation and brightness square, a hue strip and the hex value. It follows the
 * pointer live and calls `onChange` with `#rrggbb` when a drag ends, a key step is made or the hex is entered.
 */
export function ColorPicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const [text, setText] = useState(value);
  const latest = useRef(hsv);
  const hex = hsvToHex(hsv);
  const show = useCallback((next: Hsv) => {
    latest.current = next;
    setHsv(next);
    setText(hsvToHex(next));
  }, []);
  // A color set from outside (a swatch) replaces what's shown; our own commits come back equal and change nothing.
  useEffect(() => {
    if (/^#[0-9a-f]{6}$/i.test(value) && value.toLowerCase() !== hsvToHex(latest.current)) show(hexToHsv(value));
  }, [value, show]);
  const commit = () => onChange(hsvToHex(latest.current));
  const [h, s, v] = hsv;
  const step = (e: KeyboardEvent, axes: (dx: number, dy: number) => Hsv) => {
    const d = (
      { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>
    )[e.key];
    if (!d) return;
    e.preventDefault();
    const next = axes((d[0] ?? 0) * (e.shiftKey ? 0.1 : 0.02), (d[1] ?? 0) * (e.shiftKey ? 0.1 : 0.02));
    show(next);
    onChange(hsvToHex(next));
  };
  return (
    <div className="ms-cp" style={{ "--cp-h": h } as CSSProperties}>
      <div
        className="ms-cp-sv"
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuetext={hex}
        aria-valuenow={Math.round(s * 100)}
        onPointerDown={(e) => drag(e, (x, y) => show([latest.current[0], x, 1 - y]), commit)}
        onKeyDown={(e) => step(e, (dx, dy) => [h, clamp(s + dx), clamp(v - dy)])}
      >
        <span className="ms-cp-knob" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%` }} />
      </div>
      <div
        className="ms-cp-hue"
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(h)}
        onPointerDown={(e) => drag(e, (x) => show([x * 360, latest.current[1], latest.current[2]]), commit)}
        onKeyDown={(e) => step(e, (dx) => [clamp(h / 360 + dx) * 360, s, v])}
      >
        <span className="ms-cp-knob" style={{ left: `${(h / 360) * 100}%` }} />
      </div>
      <input
        className="ms-cp-hex"
        aria-label="Hex color"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          const t = e.currentTarget.value.trim();
          setText(t);
          if (/^#[0-9a-f]{6}$/i.test(t)) {
            setHsv(hexToHsv(t));
            onChange(t.toLowerCase());
          }
        }}
      />
    </div>
  );
}
