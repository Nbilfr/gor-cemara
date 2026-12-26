import type { FastifyReply } from 'fastify';

const MAX_LISTENERS = 500;
const HEARTBEAT_MS = 25_000;

/** Menyiarkan tanggal yang jadwalnya berubah lewat server-sent events. Berlaku untuk satu proses server. */
export class ScheduleFeed {
  readonly #open = new Set<FastifyReply['raw']>();
  readonly #heartbeat = setInterval(() => this.#write(': hidup\n\n'), HEARTBEAT_MS).unref();

  subscribe(reply: FastifyReply): boolean {
    if (this.#open.size >= MAX_LISTENERS) return false;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    this.#open.add(res);
    res.on('close', () => this.#open.delete(res));
    return true;
  }

  announce(date: string): void {
    this.#write(`data: ${date}\n\n`);
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const res of this.#open) res.end();
  }

  #write(chunk: string): void {
    for (const res of this.#open) res.write(chunk);
  }
}
