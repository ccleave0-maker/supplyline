import { costCodeUpdateInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { removeCostCode, updateCostCode } from '@/services/cost-codes';

export const { PATCH, DELETE, OPTIONS } = route({
  PATCH: async ({ req, auth, params }) => updateCostCode(auth, params.id!, params.cid!, await parseJson(req, costCodeUpdateInput)),
  DELETE: async ({ auth, params }) => {
    await removeCostCode(auth, params.id!, params.cid!);
    return { ok: true };
  },
});
