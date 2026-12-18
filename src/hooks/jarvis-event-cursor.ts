/** Tracks the persistently received prefix of one execution's event sequence. */
export class JarvisEventCursor {
  private contiguous = 0;
  private readonly ahead = new Set<number>();

  get afterSequence() {
    return this.contiguous;
  }

  get hasGap() {
    return this.ahead.size > 0;
  }

  receive(sequence: number): boolean {
    if (sequence <= this.contiguous || this.ahead.has(sequence)) return false;
    this.ahead.add(sequence);
    while (this.ahead.delete(this.contiguous + 1)) {
      this.contiguous += 1;
    }
    return true;
  }
}
