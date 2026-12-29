import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const httpDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duracao das requisicoes HTTP',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});
export const providerDuration = new Histogram({
  name: 'provider_request_duration_seconds',
  help: 'Duracao das chamadas ao provedor de pagamento',
  labelNames: ['operation', 'outcome'] as const,
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15],
  registers: [registry],
});
export const paymentTransitions = new Counter({
  name: 'payment_transitions_total',
  help: 'Transicoes de estado de pagamentos',
  labelNames: ['to', 'source'] as const,
  registers: [registry],
});
export const webhooksReceived = new Counter({
  name: 'webhooks_received_total',
  help: 'Notificacoes recebidas por resultado',
  labelNames: ['outcome'] as const,
  registers: [registry],
});
