export class CommandOutput {
  private buffer?: Buffer;
  private length = 0;
  truncated = false;

  append(data: Buffer): void {
    this.buffer ??= Buffer.alloc(256 * 1024);
    const copied = data.copy(this.buffer, this.length);
    this.length += copied;
    this.truncated ||= copied < data.length;
  }

  get text(): string {
    return this.buffer?.toString("utf8", 0, this.length) ?? "";
  }
}
