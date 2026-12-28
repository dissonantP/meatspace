/**
 * The script the client puts first in every page of a Site here (site-storage.ts), called with what the Site's
 * localStorage holds. Such a page is from nowhere (../site/address.ts), so the browser refuses it storage: this gives it
 * `localStorage` and `sessionStorage` that the client keeps instead. Text rather than a function, whose source a build
 * step could change.
 */
export const PAGE_SCRIPT = String.raw`(saved) => {
  const url = new URL("storage", document.currentScript.src).href;
  /** The most one area holds, in characters of keys and values. */
  const MOST = 5000000;
  /** A request this small goes on after the page is closed. The browser lets 64 KB of them be on their way at once. */
  const LASTING = 30000;
  const random = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

  const nothing = () => ({ clear: false, changes: new Map() });
  const empty = (batch) => !batch.clear && !batch.changes.size;
  const merged = (first, then) =>
    then.clear ? then : { clear: first.clear, changes: new Map([...first.changes, ...then.changes]) };
  const apply = (items, { clear, changes }) => {
    if (clear) items.clear();
    for (const [key, value] of changes) value === null ? items.delete(key) : items.set(key, value);
  };
  const sizeOf = (items) => [...items].reduce((n, [key, value]) => n + key.length + value.length, 0);
  const synchronously = (method, address, body) => {
    const request = new XMLHttpRequest();
    request.open(method, address, false);
    request.send(body);
    return request;
  };

  /** One area: what it holds, and what it has yet to tell the client. */
  const area = (address, first, changed) => {
    const page = random();
    let { rev, items } = first;
    items = new Map(items);
    let used = sizeOf(items);
    let pending = nothing();
    let sending;
    let seq = 0;
    /** About how much is pending, in characters. */
    let queued = 0;
    /** How many changes this page has made. */
    let written = 0;
    let looking = false;

    const body = (batch) => JSON.stringify({ page, seq: ++seq, clear: batch.clear, changes: [...batch.changes] });
    const refused = (status) => console.warn("This Site's storage wasn't saved: " + status);
    const done = () => {
      sending = undefined;
      flush();
    };
    const failed = (batch) => {
      if (sending !== batch) return;
      sending = undefined;
      pending = merged(batch, pending);
      setTimeout(flush, 2000);
    };
    /** Sends what the client hasn't got: in the background, or before going on if it's too much to outlive the page. */
    const flush = () => {
      if (empty(pending)) return;
      const all = sending ? merged(sending, pending) : pending;
      const big = new Blob([JSON.stringify([...all.changes])]).size > LASTING;
      if (sending && !big) return;
      const text = body(all);
      queued = 0;
      pending = nothing();
      sending = all;
      if (big) {
        try {
          const { status } = synchronously("POST", address, text);
          if (status >= 500) return failed(all);
          if (status !== 200) refused(status);
          sending = undefined;
        } catch {
          failed(all);
        }
        return;
      }
      fetch(address, { method: "POST", body: text, keepalive: true }).then(
        (response) => {
          if (sending !== all) return;
          if (response.status >= 500) return failed(all);
          if (!response.ok) refused(response.status);
          done();
        },
        () => failed(all),
      );
    };
    addEventListener("pagehide", () => {
      const all = sending ? merged(sending, pending) : pending;
      if (empty(all)) return;
      fetch(address, { method: "POST", body: body(all), keepalive: true }).catch(() => {});
    });
    /** Much is sent before the script goes on: Firefox sends nothing more for a page that has asked to reload. */
    const change = (batch, chars) => {
      const waiting = !empty(pending);
      written++;
      pending = merged(pending, batch);
      queued += chars;
      if (queued > LASTING / 3) flush();
      else if (!waiting) queueMicrotask(flush);
    };

    /**
     * Takes what other pages of the Site have written since. An answer that this page wrote during, or before the client
     * had all of it, may be older than what the page holds: the next one is taken instead.
     */
    const refresh = async () => {
      if (looking || sending || !empty(pending)) return;
      looking = true;
      const before = written;
      try {
        const response = await fetch(address + (address.includes("?") ? "&" : "?") + "since=" + rev);
        if (response.status !== 200) return;
        const now = await response.json();
        if (written !== before) return;
        const old = items;
        rev = now.rev;
        items = new Map(now.items);
        used = sizeOf(items);
        for (const key of new Set([...old.keys(), ...items.keys()]))
          if (old.get(key) !== items.get(key)) changed(key, old.get(key) ?? null, items.get(key) ?? null);
      } finally {
        looking = false;
      }
    };

    const methods = {
      getItem: (key) => items.get(String(key)) ?? null,
      setItem: (key, value) => {
        key = String(key);
        value = String(value);
        const old = items.get(key);
        const size = used + value.length - (old === undefined ? -key.length : old.length);
        if (size > MOST) throw new DOMException("This Site's storage is full.", "QuotaExceededError");
        if (old === value) return;
        used = size;
        items.set(key, value);
        change({ clear: false, changes: new Map([[key, value]]) }, key.length + value.length);
      },
      removeItem: (key) => {
        key = String(key);
        const old = items.get(key);
        if (old === undefined) return;
        used -= key.length + old.length;
        items.delete(key);
        change({ clear: false, changes: new Map([[key, null]]) }, key.length);
      },
      clear: () => {
        used = 0;
        items.clear();
        change({ clear: true, changes: new Map() }, 0);
      },
      key: (index) => [...items.keys()][index] ?? null,
    };
    const own = Object.fromEntries(
      Object.entries(methods).map(([name, value]) => [name, { configurable: true, value }]),
    );
    own.length = { configurable: true, get: () => items.size };
    const target = Object.create(Storage.prototype, own);
    const named = (key) => typeof key === "string" && !(key in target);
    const storage = new Proxy(target, {
      get: (t, key) => (named(key) ? items.get(key) : Reflect.get(t, key)),
      set: (t, key, value) => {
        if (typeof key !== "string") return Reflect.set(t, key, value);
        methods.setItem(key, value);
        return true;
      },
      has: (t, key) => key in t || items.has(key),
      deleteProperty: (t, key) => {
        methods.removeItem(key);
        return true;
      },
      ownKeys: () => [...items.keys()],
      getOwnPropertyDescriptor: (t, key) =>
        items.has(key) ? { configurable: true, enumerable: true, writable: true, value: items.get(key) } : undefined,
    });
    return { storage, refresh };
  };

  const local = () => {
    const made = area(url, saved, (key, oldValue, newValue) =>
      dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, url: location.href })),
    );
    const look = () => document.hidden || made.refresh().catch(() => {});
    setInterval(look, 3000);
    for (const event of ["focus", "visibilitychange", "pageshow"]) addEventListener(event, look);
    return made.storage;
  };

  /** The tab is told apart by its window's name, which the next page in it has too; the client keeps what it holds. */
  const session = () => {
    const known = /^meatspace-tab:([0-9a-f]{32})$/.exec(window.name)?.[1];
    const tab = known ?? random();
    if (!window.name) window.name = "meatspace-tab:" + tab;
    const address = url + "?tab=" + tab;
    let first = { rev: 0, items: [] };
    if (known) {
      try {
        const { status, responseText } = synchronously("GET", address);
        if (status === 200) first = JSON.parse(responseText);
      } catch {}
    }
    return area(address, first, () => {}).storage;
  };

  for (const [name, make] of [["localStorage", local], ["sessionStorage", session]]) {
    let storage;
    Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => (storage ??= make()) });
  }
  // These throw as well in a page from nowhere, which would stop a script that only looks: there are just none.
  Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: () => {} });
  delete Navigator.prototype.serviceWorker;
}`;
