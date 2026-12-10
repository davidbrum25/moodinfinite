import { handleMetricsRequest } from '../../../lib/metrics-api.js';

export function onRequest(context) {
    return handleMetricsRequest(context.request, context.env, {
        waitUntil: (promise) => context.waitUntil(promise),
    });
}
