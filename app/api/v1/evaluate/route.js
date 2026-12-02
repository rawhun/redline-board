import { handle } from '../../../../lib/http.js';
import { evaluate, evaluationSchema } from '../../../../lib/evaluate.js';

export const maxDuration = 200;

export function POST(request) {
  return handle(request, evaluationSchema, evaluate, 180_000);
}
