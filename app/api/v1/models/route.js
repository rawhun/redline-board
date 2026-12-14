import { z } from 'zod';
import { handle } from '../../../../lib/http.js';
import { connectionSchema, discoverModels, isFreeModel, ProviderError } from '../../../../lib/providers.js';

export const maxDuration = 30;

const input = z.strictObject({ connection: connectionSchema });

export function POST(request) {
  return handle(request, input, async ({ connection }, signal) => {
    const models = await discoverModels(connection, signal);
    if (!models.length) throw new ProviderError('No compatible chat models were found for this connection.', 422);
    return {
      models, suggestedModel: models.find(({ free }) => free === true)?.id ?? models[0].id,
      ...(isFreeModel(connection) && { publicCatalog: true }),
    };
  }, 25_000);
}
