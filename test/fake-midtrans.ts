import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Server tiruan yang mengikuti docs.midtrans.com. Hanya dipakai tes, tidak pernah ikut terpasang. */
export async function fakeMidtrans(serverKey: string, signatureKey: string) {
  interface Order { amount: number; status: string; id: string; fraud?: string }
  const orders = new Map<string, Order>(), replays = new Map<string, object>();
  const state = { down: false, loseNextReply: false, charges: 0, statusCalls: 0, lastCharge: null as unknown, paidAmount: null as number | null };
  let base = '';
  const view = (orderId: string, o: Order, code: string) => ({
    status_code: code, transaction_id: o.id, order_id: orderId, gross_amount: `${state.paidAmount ?? o.amount}.00`, currency: 'IDR',
    payment_type: 'qris', transaction_status: o.status, fraud_status: o.fraud ?? 'accept', acquirer: 'gopay',
  });
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const send = (body: object, http = 200) => res.writeHead(http, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (state.down) return send({ status_code: '503', status_message: 'down' }, 503);
    if (req.headers.authorization !== `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`)
      return send({ status_code: '401', status_message: 'Access denied' }, 401);
    if (req.method === 'POST' && req.url === '/v2/charge') {
      const key = String(req.headers['idempotency-key']);
      if (!replays.has(key)) {
        const body = JSON.parse(raw), { order_id, gross_amount } = body.transaction_details;
        if (orders.has(order_id)) return send({ status_code: '406', status_message: 'Duplicate order ID' });
        state.charges++; state.lastCharge = body;
        const order = { amount: gross_amount, status: 'pending', id: `trx-${state.charges}` };
        orders.set(order_id, order);
        replays.set(key, { ...view(order_id, order, '201'), actions: [{ name: 'generate-qr-code', method: 'GET', url: `${base}/v2/qris/${order.id}/qr-code` }] });
      }
      if (state.loseNextReply) { state.loseNextReply = false; return req.socket.destroy(); }
      return send(replays.get(key)!);
    }
    const [, orderId = '', action] = /^\/v2\/([^/]+)\/(status|expire)$/.exec(req.url ?? '') ?? [];
    const order = orders.get(orderId);
    if (action === 'status') state.statusCalls++;
    if (!order) return send({ status_code: '404', status_message: "Transaction doesn't exist." });
    if (action === 'status') return send(view(orderId, order, order.status === 'pending' ? '201' : '200'));
    if (order.status !== 'pending') return send({ status_code: '412', status_message: 'Merchant cannot modify the status of the transaction' });
    order.status = 'expire';
    return send(view(orderId, order, '407'));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base, state, orders,
    set: (orderId: string, status: string) => { orders.get(orderId)!.status = status; },
    notification(orderId: string, key = signatureKey) {
      const body = view(orderId, orders.get(orderId)!, '200');
      return { ...body, signature_key: createHash('sha512').update(body.order_id + body.status_code + body.gross_amount + key).digest('hex') };
    },
    close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }),
  };
}
