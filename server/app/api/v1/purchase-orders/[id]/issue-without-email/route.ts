import { poIssueWithoutEmailInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { issuePoWithoutEmail } from '@/services/purchasing';

// Admin only: issue and number the PO without emailing the supplier (the reason is kept).
export const { POST, OPTIONS } = route({
  POST: async ({ req, auth, params }) => issuePoWithoutEmail(auth, params.id!, (await parseJson(req, poIssueWithoutEmailInput)).reason),
});
