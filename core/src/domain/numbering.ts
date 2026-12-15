/** "JOB#2249 LIST#1". Drafts have no list number yet: "JOB#2249 DRAFT". */
export function formatListLabel(jobNumber: string, listNo: number | null | undefined): string {
  const job = `JOB#${jobNumber.trim()}`;
  return listNo == null ? `${job} DRAFT` : `${job} LIST#${listNo}`;
}

/** L1, L2 … */
export function formatLineNo(lineNo: number): string {
  if (!Number.isInteger(lineNo) || lineNo < 1) throw new Error(`Invalid line number: ${lineNo}`);
  return `L${lineNo}`;
}

/**
 * What a BOL line is called in its "List / L#" column, the same on screens, PDFs and emails: its order
 * line ("JOB#2249 LIST#1 L3"), else "Typed-in item" (typed on the BOL), else "Added item" (stock with no
 * order line).
 */
export function bolLineRef(l: { orderLabel: string | null; orderLineNo: number | null; manual?: boolean }): string {
  if (l.orderLabel) return l.orderLineNo && l.orderLineNo >= 1 ? `${l.orderLabel} ${formatLineNo(l.orderLineNo)}` : l.orderLabel;
  return l.manual ? 'Typed-in item' : 'Added item';
}

export function parseLineNo(label: string): number | null {
  const m = /^\s*L?\s*(\d+)\s*$/i.exec(label);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}

/** Parses "JOB#2249 LIST#1" (also tolerant of spacing / case / missing '#'). */
export function parseListLabel(label: string): { jobNumber: string; listNo: number } | null {
  const m = /^\s*JOB\s*#?\s*(\S+)\s+LIST\s*#?\s*(\d+)\s*$/i.exec(label);
  if (!m) return null;
  return { jobNumber: m[1]!, listNo: Number(m[2]) };
}

/** Counter keys used with the server's atomic sequence table. */
export const counterKeys = {
  jobList: (jobId: string) => `list:${jobId}`,
  companyOrder: (companyId: string) => `order:${companyId}`,
  companyBol: (companyId: string) => `bol:${companyId}`,
  /** PO numbers, prefix + number style: one count per company */
  companyPo: (companyId: string) => `po:${companyId}`,
  /** PO numbers, job + PO + count style: one count shared by every company in the organization */
  organizationPo: (organizationId: string) => `po-org:${organizationId}`,
};

// ---------------------------------------------------------------------------
// PO numbers
// ---------------------------------------------------------------------------

/**
 * A PO that is waiting for its number (the organization gives numbers only when the PO is
 * emailed to the supplier) carries an internal placeholder starting with this. It is never shown,
 * and can't be typed as a PO number, so a real number (even one like "DRAFT-2") is never mistaken for it.
 */
export const HELD_PO_PREFIX = '~HELD~';
export const HELD_PO_LABEL = 'No number yet — given when emailed to the supplier';

export function isHeldPoNumber(poNumber: string | null | undefined): boolean {
  return !!poNumber && poNumber.toUpperCase().startsWith(HELD_PO_PREFIX);
}

/** The PO number as people should see it ("26-BC265-PO0123", or the "no number yet" note). */
export function displayPoNumber(poNumber: string): string {
  return isHeldPoNumber(poNumber) ? HELD_PO_LABEL : poNumber;
}

/** "PO 26-BC265-PO0123", or "PO (no number yet — given when emailed to the supplier)". */
export function poRef(poNumber: string): string {
  return isHeldPoNumber(poNumber) ? `PO (${HELD_PO_LABEL.charAt(0).toLowerCase()}${HELD_PO_LABEL.slice(1)})` : `PO ${poNumber}`;
}

/**
 * Buying refused a save because a line went on a PO after the panel opened. It may have been the
 * buyer's own earlier save (its reply lost, then Save tapped again), so it doesn't blame anyone else.
 * `line` is "L3", `po` is a poRef ("PO 0101").
 */
export function alreadyOnPoMessage(line: string, po: string): string {
  return `${line} was just put on ${po} (maybe by your last save). Reload to see what’s left to buy.`;
}

/** The PO number as printed on its PDFs (and their titles / file names): "DRAFT" while it waits for its number. */
export function printedPoNumber(poNumber: string): string {
  return isHeldPoNumber(poNumber) ? 'DRAFT' : poNumber;
}

/** The PDF file name for a PO or its packing list ("PO-26-BC265-PO0123.pdf", "Packing-list-DRAFT.pdf"). */
export function poFileName(poNumber: string, packing = false): string {
  return `${packing ? 'Packing-list' : 'PO'}-${printedPoNumber(poNumber).replace(/[^\w-]+/g, '-')}.pdf`;
}

/** A PO for no job and no unit uses this in front of the shared count (equipment POs use their unit number). */
export const EQUIPMENT_PO_JOB = 'EQ';

/** Job number (spaces removed) + "-PO" + the shared count padded to 4 digits: "26-BC265-PO0123". */
export function formatJobPoNumber(jobNumber: string | null | undefined, count: number): string {
  const job = (jobNumber ?? '').replace(/\s+/g, '') || EQUIPMENT_PO_JOB;
  return `${job}-PO${String(count).padStart(4, '0')}`;
}

/** The shared count at the end of a job-style PO number ("26-BC265-PO0123" → 123), or null. */
export function jobPoCount(poNumber: string): number | null {
  const m = /-PO(\d{1,9})$/i.exec(poNumber.trim());
  return m ? Number(m[1]) : null;
}

/**
 * The same job-style PO with another job in front, keeping its shared count
 * ("26-BC265-PO0123" moved to job 30-XY100 → "30-XY100-PO0123"). Null when it isn't a job-style number.
 */
export function withJobNumber(poNumber: string, jobNumber: string | null | undefined): string | null {
  const count = jobPoCount(poNumber);
  return count == null ? null : formatJobPoNumber(jobNumber, count);
}
