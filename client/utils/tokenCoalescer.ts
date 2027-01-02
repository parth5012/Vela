export interface TokenCoalescerOptions {
  initialContent?: string;
  onFlush: (accumulatedContent: string) => void;
  intervalMs?: number;
}

export class TokenCoalescer {
  private buffer = '';
  private timerId: ReturnType<typeof setTimeout> | number | null = null;
  private onFlush: (accumulatedContent: string) => void;
  private currentContent: string;
  private intervalMs: number;
  private isRaf = false;
  private commitCount = 0;

  constructor(options: TokenCoalescerOptions) {
    this.currentContent = options.initialContent || '';
    this.onFlush = options.onFlush;
    this.intervalMs = options.intervalMs ?? 33;
  }

  appendToken(token: string): void {
    if (token === '[DONE]') {
      this.flushSync();
      return;
    }
    this.buffer += token;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timerId !== null) return;

    if (typeof requestAnimationFrame === 'function') {
      this.isRaf = true;
      this.timerId = requestAnimationFrame(() => {
        this.flush();
      });
    } else {
      this.isRaf = false;
      this.timerId = setTimeout(() => {
        this.flush();
      }, this.intervalMs);
    }
  }

  flush(): void {
    this.timerId = null;
    if (this.buffer.length > 0) {
      this.currentContent += this.buffer;
      this.buffer = '';
      this.commitCount++;
      this.onFlush(this.currentContent);
    }
  }

  flushSync(): void {
    if (this.timerId !== null) {
      if (this.isRaf && typeof cancelAnimationFrame === 'function' && typeof this.timerId === 'number') {
        cancelAnimationFrame(this.timerId);
      } else {
        clearTimeout(this.timerId);
      }
      this.timerId = null;
    }
    if (this.buffer.length > 0) {
      this.currentContent += this.buffer;
      this.buffer = '';
      this.commitCount++;
      this.onFlush(this.currentContent);
    }
  }

  getCurrentContent(): string {
    return this.currentContent + this.buffer;
  }

  getCommitCount(): number {
    return this.commitCount;
  }

  dispose(): void {
    if (this.timerId !== null) {
      if (this.isRaf && typeof cancelAnimationFrame === 'function' && typeof this.timerId === 'number') {
        cancelAnimationFrame(this.timerId);
      } else {
        clearTimeout(this.timerId);
      }
      this.timerId = null;
    }
    this.buffer = '';
  }
}
