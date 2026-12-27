import { createHash, timingSafeEqual } from 'node:crypto';

export type MidtransMode = 'sandbox' | 'production';
export interface MidtransConfig { mode: MidtransMode; serverKey: string; signatureKey: string; baseUrl?: string; timeoutMs?: number }

/** 'gone': tidak dikenal Midtrans. 'dead': kedaluwarsa, dibatalkan, atau ditolak. */
export type RemoteState = { state: 'pending' | 'dead' | 'gone' } | { state: 'paid'; amount: number; transactionId: string };

const BASE = { sandbox: 'https://api.sandbox.midtrans.com', production: 'https://api.midtrans.com' };
const DEAD = new Set(['expire', 'cancel', 'deny', 'failure']);

export class MidtransError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(`Midtrans ${code}: ${message}`); this.code = code; }
}

/** Kedua kunci diisi pemasang aplikasi dari dasbor Midtrans miliknya. Tanpa keduanya, bayar online tidak ditawarkan. */
export function midtransFromEnv(env: NodeJS.ProcessEnv): MidtransConfig | null {
  const serverKey = env.MIDTRANS_SERVER_KEY?.trim(), signatureKey = env.MIDTRANS_SIGNATURE_KEY?.trim(), mode = env.MIDTRANS_MODE?.trim() || 'sandbox';
  if (!serverKey && !signatureKey) return null;
  if (!serverKey || !signatureKey) throw new Error('MIDTRANS_SERVER_KEY dan MIDTRANS_SIGNATURE_KEY harus diisi dua-duanya.');
  if (mode !== 'sandbox' && mode !== 'production') throw new Error('MIDTRANS_MODE hanya boleh sandbox atau production.');
  return { mode, serverKey, signatureKey };
}

type Reply = Record<string, unknown> & { status_code: string };

export class Midtrans {
  readonly mode: MidtransMode;
  readonly #base: string;
  readonly #auth: string;
  readonly #signatureKey: string;
  readonly #timeout: number;

  constructor(config: MidtransConfig) {
    this.mode = config.mode;
    this.#base = config.baseUrl ?? BASE[config.mode];
    this.#auth = `Basic ${Buffer.from(`${config.serverKey}:`).toString('base64')}`;
    this.#signatureKey = config.signatureKey;
    this.#timeout = config.timeoutMs ?? 8_000;
  }

  /** Mengembalikan alamat gambar QR. Dicoba dua kali dengan Idempotency-Key yang sama, jadi tidak pernah menjadi dua tagihan. */
  async chargeQris(order: { id: string; amount: number; minutes: number; item: string }): Promise<string> {
    const body = {
      payment_type: 'qris',
      transaction_details: { order_id: order.id, gross_amount: order.amount },
      item_details: [{ id: 'sewa-lapangan', name: order.item.slice(0, 50), price: order.amount, quantity: 1 }],
      qris: { acquirer: 'gopay' },
      custom_expiry: { expiry_duration: order.minutes, unit: 'minute' },
    };
    const key = createHash('sha256').update(`charge:${order.id}`).digest('hex').slice(0, 40);
    let reply: Reply;
    try { reply = await this.#call('POST', '/v2/charge', body, key); } catch (err) {
      if (err instanceof MidtransError && err.code !== 'network' && !err.code.startsWith('5')) throw err;
      reply = await this.#call('POST', '/v2/charge', body, key);
    }
    if (reply.status_code !== '201') throw problem(reply);
    const actions = Array.isArray(reply.actions) ? (reply.actions as { name?: unknown; url?: unknown }[]) : [];
    const url = ['generate-qr-code', 'generate-qr-code-v2'].map((n) => actions.find((a) => a.name === n)?.url).find((u) => typeof u === 'string');
    if (typeof url !== 'string' || !this.#trusted(url)) throw new MidtransError('qr', 'jawaban tidak memuat gambar QR');
    return url;
  }

  async status(orderId: string): Promise<RemoteState> {
    const reply = await this.#call('GET', `/v2/${encodeURIComponent(orderId)}/status`);
    if (reply.status_code === '404') return { state: 'gone' };
    const status = reply.transaction_status;
    if (typeof status !== 'string') throw problem(reply);
    if (reply.order_id !== orderId) throw new MidtransError('order', 'jawaban untuk pesanan lain');
    if (DEAD.has(status)) return { state: 'dead' };
    if (status === 'settlement' || status === 'capture') {
      if (reply.fraud_status !== undefined && reply.fraud_status !== 'accept') return { state: 'pending' };
      const amount = rupiah(reply.gross_amount);
      if (amount === null || (reply.currency !== undefined && reply.currency !== 'IDR')) throw new MidtransError('amount', 'nominal tidak terbaca');
      return { state: 'paid', amount, transactionId: String(reply.transaction_id ?? '') };
    }
    if (status === 'pending') return { state: 'pending' };
    throw new MidtransError('status', `status "${status}" tidak ditangani`);
  }

  /** Mematikan QR. false berarti Midtrans menolak karena statusnya sudah final, misalnya baru saja dibayar. */
  async expire(orderId: string): Promise<boolean> {
    const reply = await this.#call('POST', `/v2/${encodeURIComponent(orderId)}/expire`);
    if (['200', '407', '404'].includes(reply.status_code)) return true;
    if (reply.status_code === '412') return false;
    throw problem(reply);
  }

  /** SHA512(order_id + status_code + gross_amount + Signature Secret Key), sesuai dokumentasi notifikasi. */
  signatureValid(n: { order_id: string; status_code: string; gross_amount: string; signature_key: string }): boolean {
    const want = createHash('sha512').update(n.order_id + n.status_code + n.gross_amount + this.#signatureKey).digest();
    const got = Buffer.from(n.signature_key, 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
  }

  #trusted(url: string): boolean {
    if (!URL.canParse(url)) return false;
    const { protocol, hostname, origin } = new URL(url);
    return origin === this.#base || (protocol === 'https:' && /(^|\.)(midtrans\.com|veritrans\.co\.id)$/.test(hostname));
  }

  async #call(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<Reply> {
    let res: Response, data: unknown;
    try {
      res = await fetch(this.#base + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(this.#timeout),
        headers: { accept: 'application/json', authorization: this.#auth, ...(body ? { 'content-type': 'application/json' } : {}), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      data = await res.json();
    } catch (err) { throw new MidtransError('network', err instanceof Error ? err.message : 'tidak terhubung'); }
    if (typeof data !== 'object' || data === null) throw new MidtransError(String(res.status), 'jawaban bukan objek JSON');
    const reply = data as Record<string, unknown>;
    return { ...reply, status_code: String(reply.status_code ?? res.status) };
  }
}

const problem = (r: Reply) => new MidtransError(r.status_code, String(r.status_message ?? 'tanpa keterangan'));
/** Midtrans menulis nominal sebagai "140000.00". */
const rupiah = (v: unknown) => { const m = /^(\d{1,12})(?:\.00)?$/.exec(String(v ?? '')); return m ? Number(m[1]) : null; };
