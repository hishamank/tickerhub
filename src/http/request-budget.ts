/**
 * Per-call request budget.
 *
 * One provider call can make several HTTP requests (a fallback endpoint, a
 * second page, an optional add-on). The executor reserves one unit of quota
 * before dispatching a call and installs a budget here; `HttpClient` claims from
 * it before each request, so extra requests are charged too and one that would
 * exceed the quota is never sent. The budget follows the async call chain, so it
 * does not have to be threaded through every provider method. With no budget
 * installed (a provider used directly) claiming is a no-op.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";

/** Claims one request; false means the quota is spent. */
export type RequestBudget = () => boolean;

/** Raised locally when a request was withheld: the provider never saw it. */
export class RequestBudgetExhaustedError extends ProviderError {
  constructor() {
    super(
      ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      "Request quota exhausted; request not sent",
      true,
    );
  }
}

const currentBudget = new AsyncLocalStorage<RequestBudget>();

/** Run `operation` with every HTTP request inside it claiming from `budget`. */
export function withRequestBudget<T>(
  budget: RequestBudget,
  operation: () => Promise<T>,
): Promise<T> {
  return currentBudget.run(budget, operation);
}

/** Claim one request from the current call's budget, if there is one. */
export function claimRequest(): void {
  const claim = currentBudget.getStore();
  if (claim && !claim()) throw new RequestBudgetExhaustedError();
}
