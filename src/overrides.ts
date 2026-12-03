/**
 * Name overrides for generated commands. The generator derives each command name from the
 * operation's tag, path, and method. Add an entry here when a derived name reads badly or
 * collides with another one. Key: the operationId, or "METHOD /path" when the operation has
 * no operationId.
 */

export interface CommandOverride {
  group?: string;
  action?: string;
  hidden?: boolean;
  /** Print one response field raw when a query parameter has one of these values. */
  raw?: { param: string; values: string[]; field: string };
}

export const overrides: Record<string, CommandOverride> = {
  meGet: { group: 'account', action: 'get' },
  articlesGet: { raw: { param: 'format', values: ['markdown', 'html'], field: 'content' } },
  articlesCmsSyncSnapshot: { action: 'sync-snapshot' },
  publishingWebhookDeliveriesAttempts: { action: 'webhook-attempts' },
  knowledgeCustomersCreate: { action: 'add-customer' },
  knowledgeCustomersUpdate: { action: 'update-customer' },
  knowledgeCustomersRemove: { action: 'remove-customer' },
  knowledgeOverridesReset: { action: 'reset-field' },
};
