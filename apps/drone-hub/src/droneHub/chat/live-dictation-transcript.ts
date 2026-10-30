/**
 * Live dictation's text bookkeeping: which transcript items belong to which composer, and what this session last
 * wrote into it. Pure, so the Hub provider only has to read and write composers.
 */

type Item = { id: string; deltas: string; completed: string | null; discarded?: boolean };
type Part = { itemId: string; from: number };

export type LiveDictationSegment = {
  targetId: string | null;
  parts: Part[];
  /** The exact suffix this session last wrote into the composer, separator included. */
  written: string;
  /** How much of each item's text that suffix held. */
  writtenLengths: Map<string, number>;
};

export type ComposerWrite = { content: string; written: string };

function itemText(item: Item): string {
  return item.completed ?? item.deltas;
}

/** Where the dictated text goes after what is already in the composer. */
function separatorFor(content: string): string {
  if (!content.trim()) return '';
  return /\s$/.test(content) ? '' : '\n';
}

export class LiveDictationTranscript {
  private readonly items = new Map<string, Item>();
  private segment: LiveDictationSegment = { targetId: null, parts: [], written: '', writtenLengths: new Map() };

  get current(): LiveDictationSegment {
    return this.segment;
  }

  /** The text dictated into the current segment, without the separator. */
  text(): string {
    return this.segment.parts
      .map((part) => {
        const item = this.items.get(part.itemId);
        return item ? itemText(item).slice(part.from) : '';
      })
      .join('')
      // A phrase still streaming can end in a space and the next one starts with one.
      .replace(/ {2,}/g, ' ')
      // A phrase split by a send leaves its closing punctuation for the next message; it does not start one.
      .replace(/^[\s.,;:!?]+/, '');
  }

  delta(itemId: string, delta: string): void {
    const item = this.ensureItem(itemId);
    // A late delta for an item that already completed never rewrites its final text.
    if (item.completed === null) item.deltas += delta;
  }

  completed(itemId: string, transcript: string): void {
    const item = this.ensureItem(itemId);
    if (item.discarded) {
      this.items.delete(itemId);
      return;
    }
    // The final text replaces the streamed one. Keep the item's leading space, so phrases stay apart.
    const clean = transcript.trim();
    item.completed = clean ? ` ${clean}` : '';
  }

  /** True while an item in the current segment still waits for its final text. */
  hasOpenItems(): boolean {
    return this.segment.parts.some((part) => this.items.get(part.itemId)?.completed === null);
  }

  /** The composer content after this segment's latest text replaces what it wrote last. */
  write(content: string): ComposerWrite | null {
    const text = this.text();
    if (!this.segment.written) {
      if (!text) return null;
      const written = `${separatorFor(content)}${text}`;
      return { content: `${content}${written}`, written };
    }
    if (!content.endsWith(this.segment.written)) {
      // The person edited what was dictated. Their text wins: keep it, and continue after it with what they have
      // not seen yet.
      this.restart(this.segment.targetId, this.segment.writtenLengths);
      return this.write(content);
    }
    const base = content.slice(0, content.length - this.segment.written.length);
    const written = text ? `${this.segment.written.startsWith('\n') ? '\n' : ''}${text}` : '';
    if (written === this.segment.written) return null;
    return { content: `${base}${written}`, written };
  }

  committed(written: string): void {
    this.segment.written = written;
    this.segment.writtenLengths = new Map(
      this.segment.parts.map((part) => [part.itemId, itemText(this.items.get(part.itemId)!).length]),
    );
  }

  /** The composer content with this segment's dictation removed, or null when the composer no longer ends with it. */
  removeWritten(content: string): string | null {
    if (!this.segment.written || !content.endsWith(this.segment.written)) return null;
    return content.slice(0, content.length - this.segment.written.length);
  }

  /** Text spoken from now on goes to a new segment for this target. Text already spoken stays with the old one. */
  restartSegment(targetId: string | null): void {
    this.restart(targetId, null);
  }

  /**
   * Drops this segment's text, words still arriving for its phrases included, and starts an empty one. The items stay
   * known, so their late words are not taken for new speech.
   */
  discardSegment(): void {
    for (const part of this.segment.parts) {
      const item = this.items.get(part.itemId);
      if (item && item.completed !== null) this.items.delete(part.itemId);
      else if (item) item.discarded = true;
    }
    this.segment = { targetId: this.segment.targetId, parts: [], written: '', writtenLengths: new Map() };
  }

  /** Moves the segment to another composer without sending it, e.g. when it had no composer yet. */
  retarget(targetId: string | null): void {
    this.segment = { ...this.segment, targetId, written: '', writtenLengths: new Map() };
  }

  /** Starts a new segment after `consumed` of each item's text, or after all of it when `consumed` is null. */
  private restart(targetId: string | null, consumed: Map<string, number> | null): void {
    const carried: Part[] = [];
    for (const part of this.segment.parts) {
      const item = this.items.get(part.itemId);
      if (!item) continue;
      const text = itemText(item);
      const from = consumed ? (consumed.get(part.itemId) ?? part.from) : text.length;
      // Words still arriving for an open phrase, and words not shown yet, continue in the new segment.
      if (item.completed === null || from < text.length) carried.push({ itemId: part.itemId, from });
      else this.items.delete(part.itemId);
    }
    this.segment = { targetId, parts: carried, written: '', writtenLengths: new Map() };
  }

  private ensureItem(itemId: string): Item {
    let item = this.items.get(itemId);
    if (!item) {
      item = { id: itemId, deltas: '', completed: null };
      this.items.set(itemId, item);
      this.segment.parts.push({ itemId, from: 0 });
    }
    return item;
  }
}
