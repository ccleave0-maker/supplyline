/*
 * The PO editor saves the whole list of lines and sends back the PO's `version` it started from
 * (the save is refused if someone else changed the PO since). After its own save goes through,
 * the screen must start from what it just saved: the new version, and the ids (and order-list
 * links) the saved lines got. Otherwise a second save from the same screen (e.g. after "Save &
 * issue" saved the lines but issuing failed) is refused as someone else's change, and lines that
 * were new the first time would be saved as new lines again.
 */

/** The parts of a saved PO line the editor's rows take on. */
export interface SavedPoLineRef {
  id: string;
  orderLineId: string | null;
  orderLabel?: string | null;
}

/**
 * The editor's rows with the ids and order-list links of the lines just saved. Rows the save left
 * out (blank ones) stay as they are; the others match the saved lines in order (the server numbers
 * them 1, 2, 3 … in the order sent). Returns null if they don't match one for one — the screen
 * should then not treat the save as its new starting point (a reload is safer).
 */
export function rebaseEditorLines<R extends { id?: string; orderLineId: string | null; orderLabel?: string | null }>(
  rows: readonly R[],
  isBlank: (row: R) => boolean,
  saved: readonly SavedPoLineRef[],
): R[] | null {
  if (rows.filter((r) => !isBlank(r)).length !== saved.length) return null;
  let k = 0;
  return rows.map((r) => {
    if (isBlank(r)) return r;
    const s = saved[k++]!;
    return { ...r, id: s.id, orderLineId: s.orderLineId, ...(s.orderLabel !== undefined ? { orderLabel: s.orderLabel } : {}) };
  });
}
