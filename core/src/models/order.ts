import { z } from 'zod';
import type { LineShipment } from './schedule';
import type { LineStatus, OrderStatus } from '../domain/status';
import { idSchema } from './common';

export const UOM_SUGGESTIONS = [
  'EA', 'PC', 'SET', 'PAIR', 'LOT', 'BOX', 'BAG', 'ROLL', 'BUNDLE', 'SHEET', 'PALLET',
  'M', 'FT', 'LF', 'M2', 'SF', 'M3', 'YD3', 'L', 'GAL', 'KG', 'LB', 'TON', 'TONNE', 'HR', 'DAY',
] as const;

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-15')
  .nullable()
  .optional();

export const orderLineInput = z.object({
  description: z.string().trim().min(1, 'Description is required').max(500),
  quantity: z.number({ message: 'Enter a quantity' }).positive('Quantity must be more than 0').max(1e9),
  uom: z.string().trim().toUpperCase().min(1, 'Unit is required').max(20),
  costCode: z
    .string()
    .trim()
    .max(40)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  orderedByInitials: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{1,4}$/, 'Initials are 1–4 letters'),
  requiredOnSite: dateOnly,
});
export type OrderLineInput = z.infer<typeof orderLineInput>;

/** The typed fields of a draft row (what people change). */
export const DRAFT_ROW_FIELDS = ['description', 'quantity', 'uom', 'costCode', 'orderedByInitials', 'requiredOnSite'] as const;
export type DraftRowField = (typeof DRAFT_ROW_FIELDS)[number];

const rowId = z.string().trim().min(1).max(64);

/** A grid row exactly as typed. Drafts may be incomplete; Submit checks them. */
export const draftRowSchema = z.object({
  /** Stable id, made by the app when the row is created (so several people can edit one list). */
  id: rowId,
  description: z.string().max(500).default(''),
  quantity: z.string().max(30).default(''),
  uom: z.string().max(20).default(''),
  costCode: z.string().max(40).default(''),
  orderedByInitials: z.string().max(4).default(''),
  requiredOnSite: z.string().max(10).default(''),
  /** Set by the server: who last changed the row, and when */
  lastEditedBy: z.string().max(120).optional(),
  editedById: z.string().max(64).optional(),
  editedAt: z.string().max(40).optional(),
  /** Set by the server: the list version in which the row last changed */
  rev: z.number().int().min(0).optional(),
});
export type DraftRow = z.infer<typeof draftRowSchema>;
/** Just the typed fields of a row. */
export type DraftRowContent = Pick<DraftRow, DraftRowField>;

/** Rows as older apps send them and as drafts were stored before rows had ids. */
export const looseDraftRowSchema = draftRowSchema.extend({ id: rowId.optional() });
export type LooseDraftRow = z.infer<typeof looseDraftRowSchema>;

/** A new id for a draft row. Random, so two devices never make the same one. */
export function newDraftRowId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `r_${c.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  return `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export const emptyDraftRow = (initials = ''): DraftRow => ({
  id: newDraftRowId(),
  description: '',
  quantity: '',
  uom: '',
  costCode: '',
  orderedByInitials: initials,
  requiredOnSite: '',
});

export const isBlankRow = (r: Pick<DraftRow, 'description' | 'quantity' | 'uom' | 'costCode'>) => !r.description.trim() && !r.quantity.trim() && !r.uom.trim() && !r.costCode.trim();

/** The most lines one order list can have (everyone's lines together). */
export const MAX_DRAFT_ROWS = 500;
/** Shown when a save would take a shared list past MAX_DRAFT_ROWS. */
export const DRAFT_TOO_LONG_MESSAGE = `This list has reached ${MAX_DRAFT_ROWS} lines. Start a new list for the rest.`;

const savedNotes = z.string().trim().max(2000).nullable().optional();

/**
 * Saving a draft (current apps): only what changed since the version the app last had.
 * The server merges it with other people's changes; a row both people changed is a conflict.
 */
export const draftChangesInput = z.object({
  /** The list version the app last had from the server */
  baseVersion: z.number().int().min(0),
  /** New and changed rows. baseRev: the row's rev the change was made on (none for a new row). */
  upsert: z
    .array(
      draftRowSchema
        .pick({ id: true, description: true, quantity: true, uom: true, costCode: true, orderedByInitials: true, requiredOnSite: true })
        .extend({ baseRev: z.number().int().min(0).nullable().optional() }),
    )
    .max(MAX_DRAFT_ROWS, `An order list can have up to ${MAX_DRAFT_ROWS} lines`)
    .default([]),
  /** Removed rows, by id (optionally with the rev the app last saw) */
  delete: z
    .array(z.union([rowId, z.object({ id: rowId, baseRev: z.number().int().min(0).nullable().optional() })]))
    .max(1000)
    .default([]),
  /** The app's order of rows (ids). Rows it doesn't know about keep their place. */
  order: z.array(rowId).max(1000).optional(),
  notes: savedNotes,
  /** The notes as the app last had them from the server (to spot two people changing them) */
  notesBase: z.string().max(4000).nullable().optional(),
});
export type DraftChangesInput = z.input<typeof draftChangesInput>;
export type DraftChanges = z.infer<typeof draftChangesInput>;

/** Saving a draft the old way (older installed apps): the whole list as that person sees it. */
export const legacySaveDraftInput = z.object({
  notes: savedNotes,
  rows: z.array(looseDraftRowSchema).max(MAX_DRAFT_ROWS, `An order list can have up to ${MAX_DRAFT_ROWS} lines`),
});
export type LegacySaveDraftInput = z.input<typeof legacySaveDraftInput>;

/** Either shape: current apps send changes, older apps send the whole list. */
export const saveDraftInput = z.union([draftChangesInput, legacySaveDraftInput]);
export type SaveDraftInput = DraftChangesInput | LegacySaveDraftInput;
export const isLegacySave = (input: SaveDraftInput | DraftChanges | z.infer<typeof legacySaveDraftInput>): input is z.infer<typeof legacySaveDraftInput> =>
  'rows' in input && !('baseVersion' in input);

/** Pick the right schema for a save body (clearer messages than a union). */
export function parseSaveDraft(body: unknown): DraftChanges | z.infer<typeof legacySaveDraftInput> {
  const b = body as Record<string, unknown> | null;
  return b && typeof b === 'object' && 'baseVersion' in b ? draftChangesInput.parse(b) : legacySaveDraftInput.parse(b);
}

/** A line two people changed at the same time. Nothing is overwritten; the person picks. */
export interface DraftConflict {
  id: string;
  /**
   * bothChanged: you and someone else changed the line;
   * theyRemoved: you changed a line someone else removed;
   * youRemoved: you removed a line someone else changed.
   */
  kind: 'bothChanged' | 'theyRemoved' | 'youRemoved';
  /** Your version (null when you removed it) */
  mine: DraftRow | null;
  /** The saved version (null when they removed it) */
  theirs: DraftRow | null;
  /** Who made the other change */
  by: string | null;
}

export interface DraftNotesConflict {
  mine: string | null;
  theirs: string | null;
  by: string | null;
}

export interface SaveDraftResult {
  ok: true;
  savedAt: string;
  /** The list version after this save */
  version: number;
  /** The whole merged list as saved */
  rows: DraftRow[];
  notes: string | null;
  notesBy: string | null;
  conflicts: DraftConflict[];
  notesConflict: DraftNotesConflict | null;
}

/** Who else has a draft open right now. */
export interface DraftPresence {
  version: number;
  status: OrderStatus;
  editing: { name: string; you: boolean }[];
}

export const draftPresenceInput = z.object({
  /** One per open editor (a random id), so one person on two devices shows up */
  clientId: z.string().trim().min(8).max(64),
  leaving: z.boolean().optional(),
});
export type DraftPresenceInput = z.infer<typeof draftPresenceInput>;

export const submitOrderInput = z.object({
  /** The list version the person is looking at; if someone saved since, they see the final list first */
  version: z.number().int().min(0).nullable().optional(),
});

/** Problems found when submitting, keyed by row number (1-based) and field. */
export type RowErrors = Record<number, Partial<Record<keyof DraftRow, string>>>;

export const createOrderInput = z.object({ siteId: idSchema });

export const cancelLineInput = z.object({ reason: z.string().trim().max(300).nullable().optional() });

export interface OrderSummary {
  id: string;
  siteId: string;
  jobNumber: string;
  siteName: string;
  companyId: string;
  companyName: string;
  listNo: number | null;
  companySeq: number | null;
  /** "JOB#2249 LIST#1" or "JOB#2249 DRAFT" */
  label: string;
  status: OrderStatus;
  lineCount: number;
  createdAt: string;
  createdByName: string;
  submittedAt: string | null;
  submittedByName: string | null;
}

export interface OrderLineView {
  id: string;
  lineNo: number;
  description: string;
  quantity: number;
  uom: string;
  costCode: string | null;
  orderedByInitials: string;
  requiredOnSite: string | null;
  status: LineStatus;
  poNumbers: string[];
  /** Its POs to open / download — only for the job's PM and people who can see POs */
  poLinks: { id: string; poNumber: string }[] | null;
  /** Bought off-list on a PO: why */
  offListReason: string | null;
  vendorNames: string[];
  vendorEta: string | null;
  unitCost: number | null;
  extendedCost: number | null;
  /** Loads carrying this line: planned, on the way, delivered */
  shipments: LineShipment[];
  /** Shared custom column values, keyed by column id */
  custom: Record<string, string | number | boolean | null>;
}

export interface OrderEmailStatus {
  sent: number;
  failed: number;
  /** Plain-language warnings, e.g. no procurement email set up. */
  warnings: string[];
}

export interface OrderDetail extends OrderSummary {
  notes: string | null;
  /** Submitted lines (empty while DRAFT) */
  lines: OrderLineView[];
  /** Draft grid rows (only while DRAFT) */
  draftRows: DraftRow[];
  /** Draft: bumped on every saved change */
  draftVersion: number;
  /** Draft: who last changed the notes */
  notesBy: string | null;
  canEdit: boolean;
  canSubmit: boolean;
  canCancelLines: boolean;
  /** Procurement columns shared with the site (read-only for the site). */
  customColumns: { id: string; name: string; dataType: string }[];
  /** Valid cost codes for this job. Empty = free text allowed. */
  costCodes: { code: string; description: string | null }[];
  email: OrderEmailStatus | null;
  /** Earliest planned / on-the-way delivery for this list */
  nextDelivery: { date: string; time: string | null; bolId: string; bolLabel: string } | null;
}

export interface SubmitResult {
  order: OrderDetail;
  email: OrderEmailStatus;
}

export interface SiteInventoryRow {
  orderLineId: string;
  orderId: string;
  orderLabel: string;
  lineNo: number;
  description: string;
  uom: string;
  status: LineStatus;
  qtyOrdered: number;
  qtyShipped: number;
  leftToShip: number;
  qtyReceived: number;
  partiallyShipped: boolean;
  /** On a BOL that has left but not arrived yet */
  inTransit: number;
  /** Sitting at an in-between location, still owing a final leg */
  staged: number;
  /** At the job now (received minus returned) */
  onSite: number;
  qtyReturned: number;
  bolNumbers: number[];
  shipments: LineShipment[];
  poNumbers: { poNumber: string; purchaseOrderId: string }[];
}

export const costCodeInput = z.object({
  code: z.string().trim().min(1, 'Code is required').max(40),
  description: z.string().trim().max(200).nullable().optional(),
  siteId: idSchema.nullable().optional(),
  /** Groups codes in the order & invoice repository */
  category: z.string().trim().max(80).nullable().optional(),
});
export type CostCodeInput = z.infer<typeof costCodeInput>;

export interface CostCodeItem {
  id: string;
  code: string;
  description: string | null;
  siteId: string | null;
  category?: string | null;
}

/** Pushed to every open app when data changes, so screens refresh instantly. */
export interface LiveEvent {
  type: 'order.changed';
  orderId: string;
  siteId: string;
  companyId: string;
}
