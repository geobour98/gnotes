<script lang="ts">
  // Find in the open note (Ctrl+F): lists every match with its line; a click
  // (or Enter / Shift+Enter) jumps to it. Text is shown as plain Svelte text.
  import { findMatches, MAX_MATCHES, type Match } from "./find";

  let {
    source,
    query = $bindable(""),
    index = $bindable(-1),
    onjump,
    onclose,
  }: {
    source: string;
    query?: string;
    /** Selected match (-1 = none). */
    index?: number;
    /** Show match `index`; `nth` is its position among matches on its line. */
    onjump: (index: number, match: Match, nth: number) => void;
    onclose: () => void;
  } = $props();

  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();
  let lines = $derived(source.split("\n"));
  let matches = $derived(findMatches(source, query));

  // Keep the selection valid while the note is edited.
  $effect(() => {
    if (index >= matches.length) index = matches.length - 1;
  });

  export function focus() {
    input?.focus();
    input?.select();
  }

  function go(i: number) {
    if (!matches.length) return;
    const n = matches.length;
    index = ((i % n) + n) % n;
    const m = matches[index];
    let nth = 0;
    for (let j = index - 1; j >= 0 && matches[j].line === m.line; j--) nth++;
    onjump(index, m, nth);
    requestAnimationFrame(() =>
      list?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" }),
    );
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      go(index < 0 ? (e.shiftKey ? -1 : 0) : index + (e.shiftKey ? -1 : 1));
    } else if (e.key === "Escape") {
      e.preventDefault();
      onclose();
    }
  }

  /** The line around the match, trimmed to fit: [before, match, after]. */
  function snippet(m: Match): [string, string, string] {
    const text = lines[m.line] ?? "";
    const start = Math.max(0, m.from - 30);
    const before = (start > 0 ? "…" : "") + text.slice(start, m.from).trimStart();
    return [before, text.slice(m.from, m.to), text.slice(m.to, m.to + 80)];
  }
</script>

<aside class="find" aria-label="Find in note">
  <header>
    <span class="title">Find in note</span>
    <span class="spacer"></span>
    <button title="Close (Esc)" aria-label="Close find" onclick={onclose}>✕</button>
  </header>
  <div class="bar">
    <input
      bind:this={input}
      bind:value={query}
      oninput={() => (index = -1)}
      {onkeydown}
      placeholder="Find…"
      spellcheck="false"
      aria-label="Text to find"
    />
  </div>
  <div class="nav">
    <span class="count">
      {#if !query}
        Type to search this note
      {:else if !matches.length}
        No matches
      {:else}
        {index >= 0 ? `${index + 1} of ` : ""}{matches.length}{matches.length >= MAX_MATCHES ? "+" : ""}
        {matches.length === 1 ? "match" : "matches"}
      {/if}
    </span>
    <button
      title="Previous (Shift+Enter)"
      aria-label="Previous match"
      disabled={!matches.length}
      onclick={() => go(index < 0 ? -1 : index - 1)}
    >
      ↑
    </button>
    <button
      title="Next (Enter)"
      aria-label="Next match"
      disabled={!matches.length}
      onclick={() => go(index + 1)}
    >
      ↓
    </button>
  </div>
  <div class="list" role="listbox" aria-label="Matches" bind:this={list}>
    {#each matches as m, i (i)}
      {@const [before, hit, after] = snippet(m)}
      <div
        class="row"
        class:active={i === index}
        role="option"
        aria-selected={i === index}
        tabindex="-1"
        data-i={i}
        onclick={() => go(i)}
        onkeydown={(e) => e.key === "Enter" && go(i)}
      >
        <span class="ln">{m.line + 1}</span>
        <span class="text">{before}<mark>{hit}</mark>{after}</span>
      </div>
    {/each}
  </div>
</aside>

<style>
  .find {
    display: flex;
    flex-direction: column;
    min-height: 0;
    width: 17rem;
    flex-shrink: 0;
    border-left: 1px solid var(--border);
    background: var(--bg-side);
  }
  header {
    display: flex;
    align-items: center;
    padding: 0.4rem 0.4rem 0.4rem 0.85rem;
    border-bottom: 1px solid var(--border);
  }
  .title {
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .spacer {
    flex: 1;
  }
  button {
    border: none;
    background: none;
    color: var(--muted);
    padding: 0.1rem 0.4rem;
    font-size: 0.85rem;
  }
  button:hover:not(:disabled) {
    color: var(--fg);
  }
  button:disabled {
    opacity: 0.4;
  }
  .bar {
    padding: 0.5rem 0.6rem 0.2rem;
  }
  .bar input {
    width: 100%;
    box-sizing: border-box;
  }
  .nav {
    display: flex;
    align-items: center;
    padding: 0.15rem 0.4rem 0.35rem 0.85rem;
    border-bottom: 1px solid var(--border);
  }
  .count {
    flex: 1;
    font-size: 0.75rem;
    color: var(--muted);
  }
  .list {
    overflow-y: auto;
    flex: 1;
    padding: 0.35rem 0 1rem;
  }
  .row {
    display: flex;
    gap: 0.5rem;
    padding: 0.25rem 0.5rem;
    margin: 0 0.35rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.82rem;
  }
  .row:hover {
    background: var(--hover);
  }
  .row.active {
    background: var(--selection);
  }
  .ln {
    flex-shrink: 0;
    min-width: 1.8rem;
    text-align: right;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 0.75rem;
    padding-top: 0.05rem;
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  mark {
    background: var(--find-match);
    color: inherit;
    border-radius: 2px;
  }
</style>
