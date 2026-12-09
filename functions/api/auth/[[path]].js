import { handleAuthRequest } from '../../../lib/auth-api.js';

export function onRequest(context) {
    return handleAuthRequest(context.request, context.env, {
        waitUntil: (promise) => context.waitUntil(promise),
    });
}
