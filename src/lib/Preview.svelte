<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { findAnchor, render } from "./markdown";
  import { renderMermaid } from "./mermaid";
  import { describeLink, isOpenable, type LinkInfo } from "./links";
  import { api, formatSize, type AttachmentMeta } from "./api";
  import { escapeRegExp } from "./find";

  let {
    source,
    onscrollline,
    onrendered,
    onattachment,
    ontogglewrap,
    ontag,
    findQuery = "",
  }: {
    source: string;
    /** Find-in-note text to highlight ("" = none). */
    findQuery?: string;
    /** Fired on scroll with the 0-based (fractional) source line at the top. */
    onscrollline?: (line: number) => void;
    /** Fired after new content is laid out (e.g. to re-sync scrolling). */
    onrendered?: () => void;
    /** An attachment link was clicked. */
    onattachment?: (id: string) => void;
    /** The wrap button of the code block starting at this source line was clicked. */
    ontogglewrap?: (line: number) => void;
    /** A #tag was clicked. */
    ontag?: (tag: string) => void;
  } = $props();

  /** Hover buttons on code blocks (added after each render). */
  function addCodeTools(root: HTMLElement) {
    for (const pre of root.querySelectorAll<HTMLPreElement>("pre")) {
      const code = pre.querySelector<HTMLElement>(":scope > code[data-line]");
      if (!code || pre.querySelector(":scope > .code-tools")) continue;
      const wrapped = pre.classList.contains("wrap");
      const tools = document.createElement("div");
      tools.className = "code-tools";
      tools.innerHTML =
        `<button data-code-action="wrap" class="${wrapped ? "on" : ""}" title="${wrapped ? "Stop wrapping long lines" : "Wrap long lines"} (saved in the note)">${wrapped ? "Wrap ✓" : "Wrap"}</button>` +
        `<button data-code-action="copy" title="Copy code">Copy</button>`;
      pre.prepend(tools);
    }
  }

  /** Handles clicks on the code block buttons; returns true if it did. */
  function onCodeTool(e: MouseEvent): boolean {
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-code-action]") : null;
    const code = btn?.closest("pre")?.querySelector<HTMLElement>(":scope > code[data-line]");
    if (!btn || !code) return false;
    e.preventDefault();
    if (btn.dataset.codeAction === "wrap") {
      ontogglewrap?.(Number(code.dataset.line));
    } else {
      navigator.clipboard.writeText(code.textContent ?? "").then(
        () => {
          btn.textContent = "Copied ✓";
          setTimeout(() => (btn.textContent = "Copy"), 1200);
        },
        () => (btn.textContent = "Copy failed"),
      );
    }
    return true;
  }
  let html = $derived(render(source));

  // ---------------------------------------------------- scroll sync support

  let scroller = $state<HTMLDivElement>();
  let article = $state<HTMLElement>();
  type Anchor = { line: number; top: number };
  let anchors: Anchor[] | null = null; // cached; null = needs recompute

  /** Block elements tagged with their source line, with their offsets. */
  function getAnchors(): Anchor[] {
    if (anchors) return anchors;
    if (!scroller || !article) return [];
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    const out: Anchor[] = [{ line: 0, top: 0 }];
    for (const el of article.querySelectorAll<HTMLElement>("[data-line]")) {
      const line = Number(el.dataset.line);
      const top = el.getBoundingClientRect().top - base;
      const last = out[out.length - 1];
      if (line > last.line && top >= last.top) out.push({ line, top });
    }
    out.push({ line: source.split("\n").length, top: scroller.scrollHeight });
    return (anchors = out);
  }

  function interpolate(list: Anchor[], value: number, from: "line" | "top"): number {
    const to = from === "line" ? "top" : "line";
    let i = 0;
    while (i < list.length - 2 && list[i + 1][from] <= value) i++;
    const a = list[i];
    const b = list[i + 1] ?? a;
    const span = b[from] - a[from];
    const t = span > 0 ? Math.min(Math.max((value - a[from]) / span, 0), 1) : 0;
    return a[to] + t * (b[to] - a[to]);
  }

  export function topLine(): number {
    return scroller ? interpolate(getAnchors(), scroller.scrollTop, "top") : 0;
  }

  /** Jumps to the very top or bottom. */
  export function scrollToEdge(edge: "top" | "bottom") {
    pin = null;
    if (scroller) scroller.scrollTop = edge === "top" ? 0 : scroller.scrollHeight;
  }

  /** Scroll sync: follow the editor (any held jump is dropped). */
  export function scrollToLine(line: number) {
    pin = null;
    setLine(line);
  }

  function setLine(line: number) {
    if (scroller) scroller.scrollTop = interpolate(getAnchors(), line, "line");
  }

  // A jump (outline, search, find) can land and then be pushed away when
  // content above or around the target changes height a moment later:
  // lazy images near it load, diagrams render. So a jump is re-applied on
  // each such change for a short while, until the user scrolls.
  const PIN_MS = 2000;
  let pin: { until: number; redo: () => void } | null = null;

  function pinJump(redo: () => void) {
    pin = { until: performance.now() + PIN_MS, redo };
    redo();
  }

  function reapplyPin() {
    if (!pin) return;
    if (performance.now() > pin.until) pin = null;
    else pin.redo();
  }

  /** Puts source `line` at the top, and keeps it there while content settles. */
  export function jumpToLine(line: number) {
    pinJump(() => setLine(line));
  }

  /** The user is scrolling: stop holding the last jump. */
  function release() {
    pin = null;
  }

  function onscroll() {
    // Scrolls made by a held jump aren't the user's: don't report them to
    // scroll sync, which would drag the editor along.
    if (!pin) onscrollline?.(topLine());
  }

  // Layout changes (new content, images loading, resizing) invalidate anchors.
  $effect(() => {
    if (!article) return;
    const ro = new ResizeObserver(() => {
      anchors = null;
      reapplyPin();
    });
    ro.observe(article);
    return () => ro.disconnect();
  });
  $effect(() => {
    void html; // re-run after each render
    anchors = null;
    requestAnimationFrame(() => {
      onrendered?.();
      if (article) {
        addCodeTools(article);
        highlightFind();
        renderMermaid(article).catch(console.error);
      }
    });
  });

  // ---------------------------------------------------------- find in note
  // Matches are highlighted with the CSS Custom Highlight API (no DOM
  // changes), when the webview has it; otherwise the jump flashes the block.

  const highlights: Map<string, unknown> | null =
    typeof CSS !== "undefined" && "highlights" in CSS
      ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights
      : null;
  type HighlightCtor = new (...ranges: Range[]) => unknown;
  let findRanges: Range[] = [];

  function highlightFind() {
    findRanges = [];
    highlights?.delete("gnotes-find");
    highlights?.delete("gnotes-find-current");
    if (!findQuery || !article) return;
    const re = new RegExp(escapeRegExp(findQuery), "gi");
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement?.closest(".code-tools, style, script")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      re.lastIndex = 0;
      for (let m = re.exec(n.data); m; m = re.exec(n.data)) {
        const range = document.createRange();
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        findRanges.push(range);
      }
    }
    const H = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
    if (highlights && H && findRanges.length) highlights.set("gnotes-find", new H(...findRanges));
  }

  $effect(() => {
    void findQuery;
    highlightFind();
  });
  $effect(() => () => {
    highlights?.delete("gnotes-find");
    highlights?.delete("gnotes-find-current");
  });

  /** Scrolls to the `nth` match of the block for source `line` and marks it current. */
  export function revealFind(line: number, nth: number) {
    let first = true;
    pinJump(() => {
      revealFindNow(line, nth, first);
      first = false;
    });
  }

  function revealFindNow(line: number, nth: number, first: boolean) {
    if (!article || !scroller) return;
    let block: HTMLElement | null = null;
    for (const el of article.querySelectorAll<HTMLElement>("[data-line]"))
      if (Number(el.dataset.line) <= line) block = el;
    const inBlock = block ? findRanges.filter((r) => block.contains(r.startContainer)) : [];
    const range = inBlock[Math.min(nth, inBlock.length - 1)];
    const H = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
    highlights?.delete("gnotes-find-current");
    if (!range) {
      setLine(line);
      if (block && first) flash(block);
      return;
    }
    if (highlights && H) highlights.set("gnotes-find-current", new H(range));
    else if (block && first) flash(block);
    const r = range.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    scroller.scrollTop += r.top - box.top - scroller.clientHeight / 2;
  }

  function flash(el: HTMLElement) {
    el.classList.remove("find-flash");
    void el.offsetWidth; // restart the animation
    el.classList.add("find-flash");
    setTimeout(() => el.classList.remove("find-flash"), 1200);
  }

  type Hover = {
    info: LinkInfo;
    title: string;
    x: number;
    y: number;
    above: boolean;
    attachment?: AttachmentMeta | null; // null = missing
  };
  let hover = $state<Hover | null>(null);
  let tip = $state<HTMLDivElement>();

  /**
   * The link under `target`: <a>, image-map <area> or SVG <a> (whose URL may
   * be in xlink:href). Every kind must be caught, or a click would navigate
   * the app window itself (the backend blocks that too).
   */
  function linkFrom(target: EventTarget | null): Element | null {
    return target instanceof Element ? target.closest("a, area") : null;
  }

  function hrefOf(link: Element): string {
    return link.getAttribute("href") ?? link.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
  }

  function show(a: Element) {
    const r = a.getBoundingClientRect();
    // Prefer below the link; flip above if it would run off the bottom.
    const above = r.bottom + 90 > window.innerHeight;
    hover = {
      info: describeLink(hrefOf(a), a.textContent ?? ""),
      title: a.getAttribute("data-title") ?? "",
      x: r.left,
      y: above ? r.top - 6 : r.bottom + 6,
      above,
    };
    const info = hover.info;
    if (info.kind === "attachment") {
      api
        .attachmentMeta(info.id)
        .then((m) => hover?.info === info && (hover.attachment = m))
        .catch(() => hover?.info === info && (hover.attachment = null));
    }
  }

  // Keep the tooltip inside the window horizontally once its width is known.
  $effect(() => {
    if (!hover || !tip) return;
    const overflow = tip.getBoundingClientRect().right - (window.innerWidth - 8);
    if (overflow > 0) tip.style.left = `${Math.max(8, hover.x - overflow)}px`;
  });

  function onover(e: MouseEvent | FocusEvent) {
    const a = linkFrom(e.target);
    if (a) show(a);
  }
  function onout(e: MouseEvent | FocusEvent) {
    const a = linkFrom(e.target);
    if (a && !a.contains(e.relatedTarget as Node | null)) hover = null;
  }

  // Scroll doesn't bubble and the scrolling element is our parent pane,
  // so listen in the capture phase for any scroll.
  $effect(() => {
    const hide = () => ((hover = null), (menu = null));
    document.addEventListener("scroll", hide, true);
    return () => document.removeEventListener("scroll", hide, true);
  });

  // ------------------------------------------------------ right-click menu
  // Replaces the webview's own menu on images and links (its "open in new
  // window" would navigate the app away).

  type Menu = { x: number; y: number; items: { label: string; run: () => void }[] };
  let menu = $state<Menu | null>(null);
  let menuEl = $state<HTMLDivElement>();

  function oncontextmenu(e: MouseEvent) {
    const target = e.target instanceof Element ? e.target : null;
    const img = target?.closest<HTMLElement>("img[data-attachment]");
    const link = linkFrom(target);
    if (!img && !link) return;
    e.preventDefault();
    hover = null;
    const items: Menu["items"] = [];
    const imageId = img?.dataset.attachment;
    if (imageId) items.push({ label: "Save image as…", run: () => onattachment?.(imageId) });
    if (link) {
      const href = hrefOf(link);
      const info = describeLink(href, "");
      if (info.kind === "attachment") {
        if (info.id !== imageId)
          items.push({ label: "Save attachment as…", run: () => onattachment?.(info.id) });
      } else if (isOpenable(info)) {
        items.push({ label: "Open in browser", run: () => openUrl(href).catch(console.error) });
        items.push({
          label: info.kind === "mail" ? "Copy email address" : "Copy link address",
          run: () =>
            navigator.clipboard.writeText(info.kind === "mail" ? info.address : href).catch(console.error),
        });
      }
    }
    menu = items.length ? { x: e.clientX, y: e.clientY, items } : null;
  }

  // Keep the menu inside the window once its size is known.
  $effect(() => {
    if (!menu || !menuEl) return;
    const r = menuEl.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) menuEl.style.left = `${window.innerWidth - r.width - 8}px`;
    if (r.bottom > window.innerHeight - 8) menuEl.style.top = `${window.innerHeight - r.height - 8}px`;
  });

  /** The rendered note (for export and printing). */
  export function getArticle(): HTMLElement | undefined {
    return article;
  }

  function closeMenu(e?: Event) {
    if (menu && !(e?.target instanceof Node && menuEl?.contains(e.target))) menu = null;
  }

  // Middle-click on a link would ask the webview for a new window: ignore it.
  function onauxclick(e: MouseEvent) {
    if (linkFrom(e.target)) e.preventDefault();
  }

  // ------------------------------------------------------------ image zoom
  // Clicking an image (not one inside a link) shows it large over a dimmed
  // backdrop; any click, Escape or switching away closes it.

  let zoomed = $state<{ src: string; alt: string } | null>(null);

  function zoomTarget(target: EventTarget | null): HTMLImageElement | null {
    const img = target instanceof Element ? target.closest("img") : null;
    return img && !linkFrom(img) ? img : null;
  }

  // Never let the webview navigate away; open external links in the browser.
  function onclick(e: MouseEvent) {
    if (onCodeTool(e)) return;
    const img = zoomTarget(e.target);
    if (img) {
      hover = null;
      zoomed = { src: img.currentSrc || img.src, alt: img.alt };
      return;
    }
    const tagEl = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tag]") : null;
    if (tagEl?.dataset.tag && !tagEl.closest("a[href]")) {
      ontag?.(tagEl.dataset.tag);
      return;
    }
    const a = linkFrom(e.target);
    if (!a) return;
    e.preventDefault();
    hover = null;
    const href = hrefOf(a);
    const info = describeLink(href, a.textContent ?? "");
    if (isOpenable(info)) {
      openUrl(href).catch(console.error);
    } else if (info.kind === "attachment") {
      onattachment?.(info.id);
    } else if (info.kind === "anchor") {
      if (article) findAnchor(article, info.target)?.scrollIntoView();
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_mouse_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="scroller"
  bind:this={scroller}
  {onscroll}
  onwheel={release}
  onmousedown={release}
  ontouchstart={release}
  onkeydown={release}
>
  <article
    class="markdown"
    bind:this={article}
    {onclick}
    {onauxclick}
    {oncontextmenu}
    onmouseover={onover}
    onmouseout={onout}
    onfocusin={onover}
    onfocusout={onout}
  >
    {@html html}
  </article>
</div>

<svelte:window
  onblur={() => ((hover = null), (menu = null))}
  onmousedown={closeMenu}
  onkeydown={(e) => {
    if (e.key === "Escape") menu = null;
    // Any key closes the zoom; plain keys are swallowed so they don't reach
    // the editor hidden behind it, shortcuts (Ctrl+…) still work.
    if (zoomed) {
      zoomed = null;
      if (!e.ctrlKey && !e.metaKey) e.preventDefault();
    }
  }}
/>

{#if zoomed}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="lightbox"
    role="dialog"
    aria-modal="true"
    aria-label={zoomed.alt || "Image"}
    tabindex="-1"
    onclick={() => (zoomed = null)}
    oncontextmenu={(e) => e.preventDefault()}
  >
    <img src={zoomed.src} alt={zoomed.alt} />
  </div>
{/if}

{#if menu}
  {@const m = menu}
  <div class="ctx-menu" role="menu" bind:this={menuEl} style:left="{m.x}px" style:top="{m.y}px">
    {#each m.items as item (item.label)}
      <button
        role="menuitem"
        onclick={() => {
          menu = null;
          item.run();
        }}
      >
        {item.label}
      </button>
    {/each}
  </div>
{/if}

{#if hover}
  {@const i = hover.info}
  <div
    class="link-tip"
    class:above={hover.above}
    class:warn={i.kind === "web" && i.mismatch}
    style:left="{hover.x}px"
    style:top="{hover.y}px"
    bind:this={tip}
    role="tooltip"
  >
    {#if hover.title}<div class="title">{hover.title}</div>{/if}
    {#if i.kind === "web"}
      <div class="url">
        <span class="dim">{i.scheme}://</span><strong>{i.host}</strong><span class="dim">{i.rest}</span>
      </div>
      {#if i.scheme === "http"}<div class="note">Not encrypted (http)</div>{/if}
      {#if i.idn}<div class="note">Internationalized domain, check for look-alike characters</div>{/if}
      {#if i.mismatch}
        <div class="alert">
          ⚠ Text says <strong>{i.mismatch}</strong>, but the link goes to <strong>{i.host}</strong>
        </div>
      {/if}
      <div class="hint">Click to open in your browser</div>
    {:else if i.kind === "mail"}
      <div class="url"><span class="dim">Email </span><strong>{i.address}</strong></div>
      <div class="hint">Click to open in your mail app</div>
    {:else if i.kind === "attachment"}
      {#if hover.attachment}
        <div class="url"><span class="dim">📎 </span><strong>{hover.attachment.name}</strong></div>
        <div class="note">{hover.attachment.mime} · {formatSize(hover.attachment.size)}</div>
        <div class="hint">Click to save a decrypted copy…</div>
      {:else if hover.attachment === null}
        <div class="alert">Attachment is missing from the vault</div>
      {:else}
        <div class="url dim">📎 Attachment…</div>
      {/if}
    {:else if i.kind === "anchor"}
      <div class="url"><span class="dim">Jump to </span><strong>#{i.target}</strong></div>
    {:else}
      <div class="url dim">{i.href}</div>
      <div class="note">This link type can't be opened</div>
    {/if}
  </div>
{/if}

<style>
  article :global(img) {
    cursor: zoom-in;
  }
  article :global(a img) {
    cursor: pointer;
  }
  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 3vh 3vw;
    background: rgb(0 0 0 / 0.82);
    cursor: zoom-out;
    animation: lb-fade 0.15s ease-out;
  }
  .lightbox img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 6px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.5);
    animation: lb-zoom 0.18s ease-out;
  }
  @keyframes lb-fade {
    from {
      opacity: 0;
    }
  }
  @keyframes lb-zoom {
    from {
      transform: scale(0.92);
    }
  }
  .ctx-menu {
    position: fixed;
    z-index: 60;
    min-width: 11rem;
    padding: 0.3rem;
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
  }
  .ctx-menu button {
    display: block;
    width: 100%;
    border: none;
    background: none;
    text-align: left;
    padding: 0.4rem 0.6rem;
    font-size: 0.88rem;
    border-radius: 5px;
  }
  .ctx-menu button:hover {
    background: var(--hover);
  }
  .scroller {
    height: 100%;
    overflow: auto;
  }
  .link-tip {
    position: fixed;
    z-index: 50;
    max-width: min(36rem, calc(100vw - 16px));
    padding: 0.45rem 0.65rem;
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
    font-size: 0.82rem;
    line-height: 1.4;
    pointer-events: none;
  }
  .link-tip.above {
    transform: translateY(-100%);
  }
  .link-tip.warn {
    border-color: var(--danger);
  }
  .url {
    font-family: var(--mono);
    word-break: break-all;
  }
  .title {
    font-weight: 600;
    margin-bottom: 0.2rem;
  }
  .dim {
    color: var(--muted);
  }
  .note,
  .hint {
    color: var(--muted);
    font-size: 0.75rem;
    margin-top: 0.2rem;
  }
  .alert {
    color: var(--danger);
    margin-top: 0.3rem;
  }
</style>
