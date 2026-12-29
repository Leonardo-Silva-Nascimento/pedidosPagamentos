/** Porta do dominio para o provedor. O restante da aplicacao nao conhece a Pagsmile. */

/** null: status que o dominio nao trata; mantemos o estado atual. */
export type ProviderStatus = 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | null;

export interface ChargeRequest {
  outTradeNo: string;
  amountCents: number;
  subject: string;
  buyerId: string;
  customer: { name: string; email: string; document: string };
}

/**
 * "uncertain" existe porque um timeout NAO significa falha: a cobranca pode ter sido criada.
 * Quem chama nunca deve repetir a criacao com outro identificador sem antes consultar.
 */
export type CreateResult =
  | { kind: 'created'; tradeNo: string; qrCode: string }
  | { kind: 'rejected'; code: string }
  | { kind: 'uncertain'; code: string };

export interface TradeSnapshot {
  outTradeNo: string;
  tradeNo: string;
  status: ProviderStatus;
  rawStatus: string;
  amountCents: number | null;
  currency: string;
}

export type QueryResult = { kind: 'found'; trade: TradeSnapshot } | { kind: 'not_found' } | { kind: 'unavailable'; code: string };

export type NotificationResult =
  | { kind: 'valid'; trade: TradeSnapshot }
  | { kind: 'invalid_signature' }
  | { kind: 'invalid_payload' };

export interface PaymentGateway {
  createPixCharge(req: ChargeRequest): Promise<CreateResult>;
  query(outTradeNo: string): Promise<QueryResult>;
  readNotification(rawBody: Buffer, signatureHeader: string | undefined): NotificationResult;
}
