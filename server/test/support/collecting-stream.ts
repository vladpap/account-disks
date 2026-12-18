import { Writable } from 'node:stream';

/**
 * A writable stream that collects everything written to it, for log tests
 * (issue #33): tests drive the logger through its public output seam and
 * read the collected lines back. The four test files that each kept a copy
 * of this stream share the one class here, with the field names and
 * helpers aligned (writtenChunks, allText, parsedLines).
 */
export class CollectingStream extends Writable {
  /** Every chunk written to the stream so far, as text. */
  readonly writtenChunks: string[] = [];

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.writtenChunks.push(chunk.toString());
    callback();
  }

  /** All collected output as one string. */
  allText(): string {
    return this.writtenChunks.join('');
  }

  /** The collected output parsed as one JSON log line per entry. */
  parsedLines(): Record<string, unknown>[] {
    return this.writtenChunks
      .flatMap((chunk) => chunk.split('\n'))
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}