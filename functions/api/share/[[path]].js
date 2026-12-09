import { handleShareRequest } from '../../../lib/share-api.js';

export function onRequest(context) {
    return handleShareRequest(context.request, context.env, {
        waitUntil: (promise) => context.waitUntil(promise),
    });
}
