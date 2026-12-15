'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePlatform } from '@supplyline/platform';
import { formatCad, formatQty } from '../domain/inventory';
import { displayPoNumber, formatLineNo, poFileName, poRef } from '../domain/numbering';
import { checkDraftRows, describeRowErrors } from '../domain/order-validation';
import {
  applyVoiceOps,
  carryVoiceMarks,
  draftChangesSince,
  dropRemovedConflicts,
  firstName,
  ownVoiceRows,
  rebaseDraft,
  undoVoiceOps,
  type DraftRebase,
  type DraftSync,
  type DraftVoiceEdit,
} from '../domain/draft-merge';
import { canCancelLine, LINE_STATUS_LABELS, ORDER_STATUS_LABELS, type LineStatus } from '../domain/status';
import {
  DRAFT_TOO_LONG_MESSAGE,
  emptyDraftRow,
  isBlankRow,
  newDraftRowId,
  type DraftChanges,
  type DraftConflict,
  type DraftNotesConflict,
  type DraftPresence,
  type DraftRow,
  type OrderDetail,
  type OrderEmailStatus,
  type OrderLineView,
  type RowErrors,
  type VoiceMemoryField,
} from '../models';
import { can } from '../permissions';
import { paths } from '../routes';
import { Badge, Button, ButtonLink, Card, ConfirmDialog, ErrorBanner, focusFirstError, FormErrorSummary, Notice, PageHeader, PageLoading, TextArea, TextField, cx } from '../ui/components';
import { useAction, useWideScreen } from '../ui/hooks';
import { DraftGrid, withTrailingBlank } from '../ui/order-grid';
import { useAuthed, useLive } from '../ui/session';
import { useItemSuggestions } from '../ui/suggest';
import { DropZone } from '../ui/drop-zone';
import { str, tagVoiceChanges, untagVoiceRows, useVoiceLearning, VoiceButton } from '../ui/voice';
import { ExportButtons } from '../ui/export';
import { useCourseSeen } from './course';
import { ShipmentList } from './schedule';

function showCustom(v: string | number | boolean | null | undefined): string {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  return v == null ? '' : String(v);
}

export function statusTone(s: LineStatus | OrderDetail['status']): 'neutral' | 'brand' | 'ok' | 'danger' {
  if (s === 'CANCELLED') return 'danger';
  if (s === 'RECEIVED_ON_SITE' || s === 'COMPLETE' || s === 'RETURNED') return 'ok';
  if (s === 'DRAFT') return 'neutral';
  return 'brand';
}

export function OrderScreen() {
  const id = useSearchParams().get('id') ?? '';
  const { api } = useAuthed();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [lastEmail, setLastEmail] = useState<OrderEmailStatus | null>(null);
  const [submittedElsewhere, setSubmittedElsewhere] = useState(false);
  useCourseSeen('orderSheet', !!order && order.status !== 'DRAFT'); // guided tour, sandbox only: a submitted order sheet

  const load = useCallback(async () => {
    try {
      setOrder(await api.orders.get(id));
    } catch (e) {
      setLoadError(e);
    }
  }, [api, id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Another device changed this list: refresh. An open draft takes others' changes in by itself
  // (merging them with what is being typed), so it is left alone here.
  useLive((e) => {
    if (e.orderId === id && order && order.status !== 'DRAFT') void load();
  });

  if (loadError) return <ErrorBanner error={loadError} onRetry={load} />;
  if (!order) return <PageLoading />;

  return order.status === 'DRAFT' ? (
    <DraftEditor
      key={order.id}
      order={order}
      onSubmitted={(o, email) => {
        setOrder(o);
        setLastEmail(email);
      }}
      onSubmittedElsewhere={(o) => {
        setSubmittedElsewhere(true);
        setOrder(o);
      }}
      onGone={setLoadError}
    />
  ) : (
    <>
      {submittedElsewhere && (
        <Notice>
          {order.submittedByName ?? 'Someone else'} submitted this list while you had it open. Check the lines below; anything still missing can go on a new list.
        </Notice>
      )}
      <SubmittedOrder order={order} onChanged={setOrder} lastEmail={lastEmail} />
    </>
  );
}

/** Order-list text fields voice can learn the person's words for (what they say → what they mean). */
const ORDER_VOICE_FIELDS: Record<string, VoiceMemoryField> = { description: 'description', uom: 'uom' };

function PdfButtons({ order }: { order: OrderDetail }) {
  const { api } = useAuthed();
  const platform = usePlatform();
  const fileName = `${order.label.replace(/[#\s]+/g, '-')}.pdf`;
  const save = useAction(async () => platform.files.saveFile(fileName, await api.orders.pdf(order.id)));
  const print = useAction(async () => platform.print.printPdf(await api.orders.pdf(order.id), order.label));
  return (
    <>
      <Button variant="secondary" busy={save.busy} onClick={() => void save.run()}>
        Save order PDF
      </Button>
      <Button variant="secondary" busy={print.busy} onClick={() => void print.run()}>
        Print order
      </Button>
      {(save.error || print.error) && <ErrorBanner error={save.error ?? print.error} />}
    </>
  );
}

/** Who else has this draft open, by a heartbeat about every 20 s (see server draft-presence). */
function useDraftPresence(orderId: string, onNewer: (version: number, status: OrderDetail['status']) => void) {
  const { api } = useAuthed();
  const [editing, setEditing] = useState<DraftPresence['editing']>([]);
  const clientId = useMemo(() => newDraftRowId().replace(/^r_/, 'c_'), []);
  const newer = useRef(onNewer);
  newer.current = onNewer;
  useEffect(() => {
    let stopped = false;
    const beat = async () => {
      try {
        const p = await api.orders.presence(orderId, { clientId });
        if (stopped) return;
        setEditing(p.editing);
        newer.current(p.version, p.status);
      } catch {
        // Offline or signed out: the note just stays as it was.
      }
    };
    void beat();
    const t = setInterval(() => void beat(), 20_000);
    return () => {
      stopped = true;
      clearInterval(t);
      void api.orders.presence(orderId, { clientId, leaving: true }).catch(() => undefined);
    };
  }, [api, orderId, clientId]);
  return editing;
}

/** The text of a line, for conflict notes and the final check before submitting. */
const lineText = (r: DraftRow) =>
  [[r.quantity, r.uom].filter((x) => x.trim()).join(' '), r.description.trim() || '(no description)', r.costCode && `cost code ${r.costCode}`, r.requiredOnSite && `needed ${r.requiredOnSite}`]
    .filter(Boolean)
    .join(' · ');

function ConflictNote({ conflict, onKeepMine, onUseTheirs }: { conflict: DraftConflict; onKeepMine: () => void; onUseTheirs: () => void }) {
  const who = firstName(conflict.by);
  const text =
    conflict.kind === 'bothChanged'
      ? `${who} changed this line too. ${who}'s version: ${conflict.theirs ? lineText(conflict.theirs) : ''}`
      : conflict.kind === 'theyRemoved'
        ? `${conflict.by ? who : 'Someone'} removed this line while you were changing it.`
        : `${who} changed this line after you removed it: ${conflict.theirs ? lineText(conflict.theirs) : ''}`;
  const [mine, theirs] =
    conflict.kind === 'bothChanged' ? ['Keep mine', `Use ${who}'s`] : conflict.kind === 'theyRemoved' ? ['Keep my line', 'Remove it'] : ['Keep it', 'Remove it anyway'];
  return (
    <div role="group" aria-label="Two people changed this line" className="flex flex-wrap items-center gap-2 rounded-md p-2 text-warn-ink">
      <span className="font-semibold">{text}</span>
      <Button variant="secondary" onClick={onKeepMine}>
        {mine}
      </Button>
      <Button variant="secondary" onClick={onUseTheirs}>
        {theirs}
      </Button>
    </div>
  );
}

function DraftEditor({
  order,
  onSubmitted,
  onSubmittedElsewhere,
  onGone,
}: {
  order: OrderDetail;
  onSubmitted: (o: OrderDetail, email: OrderEmailStatus) => void;
  onSubmittedElsewhere: (o: OrderDetail) => void;
  onGone: (e: unknown) => void;
}) {
  const router = useRouter();
  const { api, me } = useAuthed();
  const initials = me.user.initials;
  const [rows, setRowsState] = useState<DraftRow[]>(() => withTrailingBlank(order.draftRows, initials));
  const [notes, setNotesState] = useState(order.notes ?? '');
  const [conflicts, setConflictsState] = useState<Record<string, DraftConflict>>({});
  const [notesConflict, setNotesConflictState] = useState<DraftNotesConflict | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  /** Why the last save failed: no answer (tried again by itself), or the list is at its line limit. */
  const [saveFailure, setSaveFailure] = useState<'noAnswer' | 'tooLong' | 'other' | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<RowErrors>({});
  const [importNote, setImportNote] = useState('');
  const [othersNote, setOthersNote] = useState('');
  const [typing, setTyping] = useState('');
  const itemSuggestions = useItemSuggestions(typing, { siteId: order?.siteId });

  // The editor works from refs so saves and merges that finish later always see the latest rows.
  const rowsRef = useRef(rows);
  const notesRef = useRef(notes);
  const conflictsRef = useRef(conflicts);
  const notesConflictRef = useRef(notesConflict);
  /** The last copy of the list from the server; edits are sent as changes against it. */
  const syncRef = useRef<DraftSync>({ base: order.draftRows, version: order.draftVersion, notes: order.notes });
  /** Saves and refreshes run one at a time, in order. */
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Someone else's change came in since the person last opened the submit check. */
  const othersSinceConfirm = useRef(false);
  /**
   * Saves whose answer never came (timeout, flaky network): the server may have applied them. The
   * next save first takes in the saved list, so the person's own earlier save isn't taken for
   * someone else's change.
   */
  const unansweredRef = useRef<DraftChanges | null>(null);
  /** Voice fill: the rows the AI was shown (ids, in order), and what the last fill changed (for Undo). */
  const voiceIdsRef = useRef<string[]>([]);
  const voiceEditRef = useRef<{ edit: DraftVoiceEdit; notes: string | null } | null>(null);

  // Voice memory: the fields voice filled in that the person then changed are remembered, so voice
  // gets their words right next time. Rows carry marks of what voice put in them (in memory only,
  // never saved; they follow rows by id through merges). Only this person's own saved text counts
  // (ownVoiceRows: never a half-typed word, never someone else's change merged in), sent when the
  // app goes to the background or the page closes, and when they leave the draft (submitted or
  // not). Each fix is sent once. Not for a deleted draft. (Not on every autosave: that would learn
  // the in-between typing.)
  const learnVoice = useVoiceLearning(ORDER_VOICE_FIELDS);
  const savedRows = useRef<DraftRow[]>([]);
  const skipLearning = useRef(false);
  useEffect(() => {
    skipLearning.current = false;
    const learnSaved = (keepalive: boolean) => {
      if (!skipLearning.current) learnVoice(savedRows.current, { keepalive });
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') learnSaved(true);
    };
    const onPageHide = () => learnSaved(true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      learnSaved(false);
      skipLearning.current = true;
    };
  }, [learnVoice]);

  const setConflicts = useCallback((c: Record<string, DraftConflict>) => {
    conflictsRef.current = c;
    setConflictsState(c);
  }, []);
  const setRows = useCallback(
    (r: DraftRow[]) => {
      rowsRef.current = r;
      setRowsState(r);
      // A line with a conflict note that the person removed: their removal settles it (and is saved).
      const c = dropRemovedConflicts(conflictsRef.current, r);
      if (c !== conflictsRef.current) setConflicts(c);
    },
    [setConflicts],
  );
  const setNotes = useCallback((n: string) => {
    notesRef.current = n;
    setNotesState(n);
  }, []);
  const setNotesConflict = useCallback((c: DraftNotesConflict | null) => {
    notesConflictRef.current = c;
    setNotesConflictState(c);
  }, []);

  const hold = () => ({ rows: new Set(Object.keys(conflictsRef.current)), notes: !!notesConflictRef.current });
  const queue = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const p = queueRef.current.then(fn, fn);
    queueRef.current = p.catch(() => undefined);
    return p;
  }, []);

  const applyRebase = useCallback(
    (rb: DraftRebase) => {
      syncRef.current = rb.sync;
      // Voice marks follow the rows by id (server copies have none); see Voice memory below.
      const merged = carryVoiceMarks(rowsRef.current, rb.rows);
      savedRows.current = ownVoiceRows(savedRows.current, rb.sync.base, merged, me.user.id);
      setRows(withTrailingBlank(merged, initials));
      if ((rb.notes ?? '') !== notesRef.current) setNotes(rb.notes ?? '');
      setConflicts(rb.conflicts);
      setNotesConflict(rb.notesConflict);
      if (rb.fromOthers) {
        othersSinceConfirm.current = true;
        setOthersNote('Someone else’s changes were added to the list.');
      }
      setDirty(!!draftChangesSince(rb.sync, rb.rows, rb.notes, { rows: new Set(Object.keys(rb.conflicts)), notes: !!rb.notesConflict }));
    },
    [initials, setRows, setNotes, setConflicts, setNotesConflict, me.user.id],
  );

  /**
   * Takes in the saved list (other people's changes) if it is newer than the editor's copy. Run
   * inside the queue. False when the list is no longer a draft here (submitted or deleted).
   */
  const pull = useCallback(async (): Promise<boolean> => {
    let o: OrderDetail;
    try {
      o = await api.orders.get(order.id);
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        skipLearning.current = true; // deleted
        onGone(e);
        return false;
      }
      return true;
    }
    if (o.status !== 'DRAFT') {
      onSubmittedElsewhere(o);
      return false;
    }
    if (o.draftVersion <= syncRef.current.version) return true;
    applyRebase(
      rebaseDraft({
        local: rowsRef.current,
        localNotes: notesRef.current,
        sync: syncRef.current,
        server: { rows: o.draftRows, version: o.draftVersion, notes: o.notes, notesBy: o.notesBy },
        unanswered: unansweredRef.current,
        conflicts: conflictsRef.current,
        notesConflict: notesConflictRef.current,
      }),
    );
    return true;
  }, [api, order.id, applyRebase, onGone, onSubmittedElsewhere]);

  /** Saves what changed since the last copy from the server, then merges the server's answer in. */
  const flush = useCallback(
    () =>
      queue(async () => {
        // An earlier save got no answer: take in the saved list first (it may hold that save).
        if (unansweredRef.current && !(await pull())) return null;
        const changes = draftChangesSince(syncRef.current, rowsRef.current, notesRef.current, hold());
        if (!changes) {
          setDirty(false);
          setSaveState('saved');
          return null;
        }
        setSaveState('saving');
        try {
          const res = await api.orders.saveDraft(order.id, changes);
          const rb = rebaseDraft({
            local: rowsRef.current,
            localNotes: notesRef.current,
            sync: syncRef.current,
            server: res,
            sent: changes,
            unanswered: unansweredRef.current,
            serverConflicts: res.conflicts,
            serverNotesConflict: res.notesConflict,
            conflicts: conflictsRef.current,
            notesConflict: notesConflictRef.current,
          });
          unansweredRef.current = null;
          applyRebase(rb);
          setSaveFailure(null);
          setSaveState('saved');
          return rb;
        } catch (e) {
          const err = e as { status?: number; code?: string };
          // No answer, or the server failed part-way: the save may have been applied.
          const noAnswer = !err.status || err.status >= 500;
          if (noAnswer) {
            const prev = unansweredRef.current;
            unansweredRef.current = prev
              ? { ...changes, upsert: [...(prev.upsert ?? []).filter((u) => !changes.upsert?.some((c) => c.id === u.id)), ...(changes.upsert ?? [])], notes: changes.notes !== undefined ? changes.notes : prev.notes }
              : changes;
          }
          setSaveFailure(noAnswer ? 'noAnswer' : err.code === 'draft_too_long' ? 'tooLong' : 'other');
          setSaveState('error');
          throw e;
        }
      }),
    [api, order.id, queue, applyRebase, pull],
  );

  /** Takes in other people's saved changes (live update, window focus, or a newer version seen). */
  const refresh = useCallback(() => queue(pull), [queue, pull]);

  useLive((e) => {
    if (e.orderId === order.id) void refresh();
  });
  useEffect(() => {
    const onFocus = () => void refresh();
    const onVisible = () => document.visibilityState === 'visible' && void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);
  const editing = useDraftPresence(order.id, (version, status) => {
    if (version > syncRef.current.version || status !== 'DRAFT') void refresh();
  });
  useEffect(() => {
    if (!othersNote) return;
    const t = setTimeout(() => setOthersNote(''), 8000);
    return () => clearTimeout(t);
  }, [othersNote]);

  const importing = useAction(async (f: { blob: Blob; name: string }) => {
    setImportNote('');
    const r = await api.importOrderSheet(order.siteId, f.blob, f.name);
    // Only empty lines make way (a line with just a unit or cost code may be someone else's work in progress).
    const kept = rowsRef.current.filter((x) => !isBlankRow(x));
    setRows(withTrailingBlank([...kept, ...r.rows], initials));
    setDirty(true);
    setImportNote(`Added ${r.rows.length} line${r.rows.length === 1 ? '' : 's'} from ${f.name}.${r.note ? ` ${r.note}` : ''}`);
  });
  const [confirming, setConfirming] = useState(false);
  /** Set when someone else changed the list since the submit check opened: the final list to look over. */
  const [finalList, setFinalList] = useState<DraftRow[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const codes = order.costCodes.map((c) => c.code);
  const check = useMemo(() => checkDraftRows(rows, codes), [rows, codes.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const lineCount = rows.filter((r) => !isBlankRow(r)).length;
  const errors = showErrors ? { ...serverErrors, ...check.errors } : {};
  const conflictCount = Object.keys(conflicts).length + (notesConflict ? 1 : 0);

  // Autosave about a second after typing stops; after a save that got no answer, try again every
  // 15 seconds (other refusals, such as the line limit, wait for the person's next change).
  const retrying = saveState === 'error' && saveFailure === 'noAnswer';
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void flush().catch(() => undefined), retrying ? 15_000 : 1000);
    return () => clearTimeout(t);
  }, [dirty, rows, notes, flush, retrying]);

  const edited = () => {
    setDirty(true);
    setServerErrors({});
  };

  /** Settles a line two people changed. */
  const settle = (id: string, keep: 'mine' | 'theirs') => {
    const c = conflictsRef.current[id];
    if (!c) return;
    const rest = { ...conflictsRef.current };
    delete rest[id];
    let next = rowsRef.current;
    if (c.kind === 'bothChanged' && keep === 'theirs' && c.theirs) next = carryVoiceMarks(next, next.map((r) => (r.id === id ? { ...c.theirs! } : r)));
    // Their removal stands, or this person's own removal goes ahead.
    if ((c.kind === 'theyRemoved' && keep === 'theirs') || (c.kind === 'youRemoved' && keep === 'theirs')) next = next.filter((r) => r.id !== id);
    // Kept a line someone else removed: it comes back as a new line.
    if (c.kind === 'theyRemoved' && keep === 'mine') next = next.map((r) => (r.id === id ? { ...r, id: newDraftRowId(), rev: undefined } : r));
    setConflicts(rest);
    setRows(withTrailingBlank(next, initials));
    edited();
  };
  const settleNotes = (keep: 'mine' | 'theirs') => {
    const c = notesConflictRef.current;
    if (!c) return;
    if (keep === 'theirs') setNotes(c.theirs ?? '');
    setNotesConflict(null);
    edited();
  };

  // A failed save or a refusal without row problems (already submitted, no access, offline) stays in the
  // dialog so it is seen; row problems close it and bring the first red field into view.
  const submit = useAction(async () => {
    try {
      await flush();
      if (Object.keys(conflictsRef.current).length || notesConflictRef.current) {
        setConfirming(false);
        throw new Error('Two people changed the same line. Pick which version to keep on the marked lines first.');
      }
      if (othersSinceConfirm.current) {
        // Someone else saved since the check opened: show the final list and ask again.
        othersSinceConfirm.current = false;
        setFinalList(rowsRef.current.filter((r) => !isBlankRow(r)));
        return;
      }
      const result = await api.orders.submit(order.id, syncRef.current.version);
      onSubmitted(result.order, result.email);
      window.scrollTo({ top: 0 });
    } catch (e) {
      const err = e as { code?: string; details?: { rows?: RowErrors } };
      if (err.code === 'draft_changed') {
        await refresh();
        // The final list shown now includes what just came in: the next "Yes" submits it.
        othersSinceConfirm.current = false;
        setFinalList(rowsRef.current.filter((r) => !isBlankRow(r)));
        return;
      }
      const rowsErr = err.details?.rows;
      if (rowsErr) {
        setServerErrors(rowsErr);
        setConfirming(false);
        focusFirstError();
      }
      throw e;
    }
  });
  const submitError = submit.error && !(submit.error as { details?: { rows?: unknown } }).details?.rows ? submit.error : null;

  const remove = useAction(async () => {
    await api.orders.remove(order.id);
    skipLearning.current = true;
    router.replace(paths.orders(order.siteId));
  });

  /** Check first: problems are shown and the first one brought into view; otherwise ask to confirm. */
  const trySubmit = () => {
    setShowErrors(true);
    submit.setError(null);
    setFinalList(null);
    othersSinceConfirm.current = false;
    if (conflictCount) submit.setError(new Error('Two people changed the same line. Pick which version to keep on the marked lines first.'));
    else if (check.ok) setConfirming(true);
    else focusFirstError();
  };

  const notices = Object.fromEntries(
    Object.values(conflicts).map((c) => [c.id, <ConflictNote key={c.id} conflict={c} onKeepMine={() => settle(c.id, 'mine')} onUseTheirs={() => settle(c.id, 'theirs')} />]),
  );
  const finalCount = finalList?.length ?? 0;

  return (
    <div className="flex flex-col gap-4 pb-20 lg:pb-0">
      <PageHeader
        back={paths.orders(order.siteId)}
        title={order.label}
        subtitle={`${order.siteName} · ${order.companyName}`}
        actions={<Badge>Draft — not yet numbered</Badge>}
      />

      {editing.length > 0 && (
        <p role="status" className="text-sm font-semibold text-brand-ink">
          Also editing: {editing.map((e) => e.name).join(', ')}
        </p>
      )}

      <p aria-live="polite" className="text-sm text-muted">
        {saveState === 'saving'
          ? 'Saving…'
          : saveState === 'error'
            ? saveFailure === 'tooLong'
              ? `${DRAFT_TOO_LONG_MESSAGE} Your newest changes aren't saved yet.`
              : saveFailure === 'noAnswer'
                ? "Couldn't save — check your connection. Trying again shortly."
                : "Couldn't save — check your connection"
            : dirty
              ? 'Unsaved changes'
              : 'All changes saved'}
        {conflictCount > 0 && ` · ${conflictCount === 1 ? 'One change needs' : `${conflictCount} changes need`} you to pick a version (marked below)`}
        {othersNote && ` · ${othersNote}`}
        {order.costCodes.length === 0 && ' · No cost code list set up: any code is accepted.'}
      </p>

      {showErrors && check.message && <ErrorBanner error={check.message} />}
      <ErrorBanner error={confirming ? null : submitError} />

      <div className="flex justify-end">
        <VoiceButton
          target={{
            screen: 'order',
            siteId: order.siteId,
            companyId: order.companyId,
            schema: {
              title: 'Order list (draft): lines of materials to order for the job',
              fields: [{ key: 'notes', label: 'Notes for procurement', type: 'text' }],
              rows: {
                label: 'order lines',
                canAdd: true,
                canRemove: true,
                fields: [
                  { key: 'description', label: 'Description', type: 'text' },
                  { key: 'quantity', label: 'Quantity', type: 'number' },
                  { key: 'uom', label: 'Unit', type: 'text', hint: 'EA, M, ROLL, SHEET, T, M3…' },
                  order.costCodes.length
                    ? { key: 'costCode', label: 'Cost code', type: 'choice', options: order.costCodes.map((c) => ({ value: c.code, label: c.description ? `${c.code} ${c.description}` : c.code })) }
                    : { key: 'costCode', label: 'Cost code', type: 'text' },
                  { key: 'requiredOnSite', label: 'Needed on site by', type: 'date' },
                ],
              },
            },
            current: () => {
              const shown = rowsRef.current.slice(0, -1).filter((r) => !isBlankRow(r));
              // The AI numbers these rows; its changes are matched back to them by id (see apply).
              voiceIdsRef.current = shown.map((r) => r.id);
              return { values: { notes: notesRef.current }, rows: untagVoiceRows(shown) };
            },
            apply: (r) => {
              const map = (v: Record<string, string | number | boolean | null>) => ({
                ...(v.description !== undefined ? { description: str(v.description) } : {}),
                ...(v.quantity !== undefined ? { quantity: str(v.quantity) } : {}),
                ...(v.uom !== undefined ? { uom: str(v.uom).toUpperCase() } : {}),
                ...(v.costCode !== undefined ? { costCode: str(v.costCode) } : {}),
                ...(v.requiredOnSite !== undefined ? { requiredOnSite: str(v.requiredOnSite) } : {}),
              });
              if (r.set.notes !== undefined) setNotes(str(r.set.notes));
              // Each row notes what voice put in it, so a later fix can be learned (voice memory): only
              // the fields voice changed, so a value it just repeated stays the person's own.
              const voiced = (row: DraftRow, values: Record<string, string | number | boolean | null>) => tagVoiceChanges(row, { ...row, ...map(values) }, ORDER_VOICE_FIELDS);
              // Other people's lines may have come in while the AI worked: changes go to the rows it
              // was shown, by id. New lines get their own ids (emptyDraftRow); changed lines keep theirs.
              const v = applyVoiceOps(rowsRef.current.slice(0, -1), voiceIdsRef.current, r.rowOps, voiced, (values) => voiced(emptyDraftRow(initials), values));
              voiceEditRef.current = { edit: v.edit, notes: r.set.notes !== undefined ? notesRef.current : null };
              setRows(withTrailingBlank(v.rows, initials));
              edited();
            },
            snapshot: () => ({ notes: notesRef.current }),
            // Undo takes back only what the voice fill did (with its voice marks); lines others added meanwhile stay.
            restore: (s) => {
              const v = voiceEditRef.current;
              voiceEditRef.current = null;
              if (!v) return;
              setRows(withTrailingBlank(undoVoiceOps(rowsRef.current.slice(0, -1), v.edit), initials));
              if (v.notes != null && notesRef.current === v.notes) setNotes(s.notes);
              edited();
            },
          }}
        />
      </div>

      <DropZone
        title="Import your own order list"
        hint="Excel or CSV in any layout — Description, Qty, Unit, Cost code and Required date are picked up wherever they are. The lines are added below for you to check."
        accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        busy={importing.busy}
        onFiles={(files) => void importing.run(files[0]!)}
      />
      <ErrorBanner error={importing.error} />
      {importNote && <Notice>{importNote}</Notice>}

      <DraftGrid
        rows={rows}
        onChange={(update) => {
          setRows(update(rowsRef.current));
          edited();
        }}
        errors={errors}
        costCodes={order.costCodes}
        items={itemSuggestions}
        onTyping={setTyping}
        initials={initials}
        notices={notices}
        myUserId={me.user.id}
      />

      <Card>
        <TextArea
          label="Notes for procurement (optional)"
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
            edited();
          }}
        />
        {notesConflict && (
          <div role="group" aria-label="Two people changed the notes" className="mt-2 flex flex-col gap-2 rounded-md bg-warn-bg p-3 text-warn-ink">
            <p className="font-semibold">
              {firstName(notesConflict.by)} changed the notes too. {firstName(notesConflict.by)}’s notes:
            </p>
            <p className="whitespace-pre-wrap">{notesConflict.theirs ?? '(none)'}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => settleNotes('mine')}>
                Keep mine
              </Button>
              <Button variant="secondary" onClick={() => settleNotes('theirs')}>
                Use {firstName(notesConflict.by)}’s
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* The problem is repeated right by the button, with a jump to the first red field. */}
      {showErrors && <FormErrorSummary message={describeRowErrors(errors) ?? check.message} />}
      <div className="flex flex-wrap gap-2">
        {order.canSubmit && (
          <Button onClick={trySubmit} className="hidden lg:inline-flex">
            Finalize / Submit
          </Button>
        )}
        <PdfButtons order={order} />
        {order.canEdit && (
          <Button variant="dangerOutline" onClick={() => setConfirmDelete(true)}>
            Delete draft…
          </Button>
        )}
      </div>

      {/* Phones: Submit stays on screen above the tab bar, like Save delivery and Issue BOL. */}
      {order.canSubmit && (
        <div className="sl-action-bar fixed inset-x-0 z-10 flex items-center justify-between gap-3 border-t border-line bg-surface p-3 lg:hidden">
          <span className="text-sm font-semibold text-ink">
            {lineCount} line{lineCount === 1 ? '' : 's'}
          </span>
          <Button onClick={trySubmit}>Finalize / Submit</Button>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title={finalList ? 'The list changed — submit this final list?' : 'Submit this order list?'}
        confirmLabel={finalList ? 'Yes, submit this list' : 'Yes, submit'}
        cancelLabel="Keep editing"
        busy={submit.busy}
        error={submitError}
        onConfirm={() => void submit.run()}
        onCancel={() => {
          setConfirming(false);
          setFinalList(null);
        }}
      >
        {finalList ? (
          <>
            <p>Someone else changed this list just now. This is the list that will be sent ({finalCount} line{finalCount === 1 ? '' : 's'}):</p>
            <ol className="mt-2 max-h-64 list-decimal overflow-y-auto pl-6 text-sm">
              {finalList.map((r) => (
                <li key={r.id}>{lineText(r)}</li>
              ))}
            </ol>
          </>
        ) : (
          <>
            {lineCount} line{lineCount === 1 ? '' : 's'} will be numbered as the next list for JOB#{order.jobNumber}. Procurement will be emailed the list for processing, the yard will
            be asked to check stock, and every line will be added to the site inventory.
          </>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this draft?"
        tone="danger"
        confirmLabel="Delete this draft"
        cancelLabel="Keep it"
        busy={remove.busy}
        error={remove.error}
        onConfirm={() => void remove.run()}
        onCancel={() => setConfirmDelete(false)}
      >
        The draft and its {lineCount} line{lineCount === 1 ? '' : 's'} are removed. Nothing has been sent yet.
      </ConfirmDialog>
    </div>
  );
}

function SubmittedOrder({ order, onChanged, lastEmail }: { order: OrderDetail; onChanged: (o: OrderDetail) => void; lastEmail: OrderEmailStatus | null }) {
  const { me } = useAuthed();
  const wide = useWideScreen(900);
  const email = lastEmail ?? order.email;
  const total = order.lines.reduce((s, l) => s + (l.extendedCost ?? 0), 0);
  const anyCost = order.lines.some((l) => l.extendedCost != null);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={paths.orders(order.siteId)}
        title={order.label}
        subtitle={`${order.siteName} · ${order.companyName} · submitted ${order.submittedAt ? new Date(order.submittedAt).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : ''} by ${order.submittedByName ?? ''}`}
        actions={<Badge tone={statusTone(order.status)}>{ORDER_STATUS_LABELS[order.status]}</Badge>}
      />

      {lastEmail && (
        <div role="status" className="rounded-lg border border-ok bg-surface p-3 text-ink">
          <strong className="text-ok">Submitted.</strong> {lastEmail.sent} email{lastEmail.sent === 1 ? '' : 's'} sent to procurement and the yard. Lines were added to the site
          inventory.
        </div>
      )}
      {email?.warnings.map((w) => <Notice key={w}>{w}</Notice>)}
      {order.nextDelivery && (
        <div className="rounded-lg border border-brand bg-surface p-3 text-ink">
          <strong>Next delivery:</strong>{' '}
          {new Date(`${order.nextDelivery.date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' })}
          {order.nextDelivery.time && ` at ${order.nextDelivery.time}`} ·{' '}
          <a href={paths.bol(order.nextDelivery.bolId)} className="font-semibold text-brand-ink underline">
            {order.nextDelivery.bolLabel}
          </a>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <PdfButtons order={order} />
        <ExportButtons
          title={order.label}
          subtitle={`${order.siteName} · ${order.companyName}`}
          companyId={order.companyId}
          columns={[
            { key: 'l', label: 'L#', width: 0.4 },
            { key: 'desc', label: 'Description', width: 3 },
            { key: 'qty', label: 'Qty', align: 'right' },
            { key: 'uom', label: 'Unit', width: 0.6 },
            { key: 'cc', label: 'Cost code' },
            { key: 'by', label: 'By', width: 0.5 },
            { key: 'req', label: 'Required' },
            { key: 'status', label: 'Status' },
            { key: 'po', label: 'PO #' },
            { key: 'vendor', label: 'Vendor', width: 1.3 },
            { key: 'eta', label: 'Vendor ETA' },
            // Export headers kept as before so spreadsheets keyed on them keep working (the screen says pre-tax).
            { key: 'unit', label: 'Unit cost', align: 'right' },
            { key: 'ext', label: 'Extended', align: 'right' },
          ]}
          rows={order.lines.map((l) => ({ l: l.lineNo, desc: l.description, qty: l.quantity, uom: l.uom, cc: l.costCode, by: l.orderedByInitials, req: l.requiredOnSite, status: LINE_STATUS_LABELS[l.status], po: l.poNumbers.map(displayPoNumber).join(', '), vendor: l.vendorNames.join(', '), eta: l.vendorEta, unit: l.unitCost, ext: l.extendedCost }))}
        />
        <ButtonLink variant="secondary" href={paths.siteInventory(order.siteId)}>
          Site inventory
        </ButtonLink>
        {can(me.user, 'procurement:work') && (
          <ButtonLink href={paths.procurementOrder(order.id)}>Open in Buying</ButtonLink>
        )}
      </div>

      {wide ? <LinesTable order={order} onChanged={onChanged} /> : <LineCards order={order} onChanged={onChanged} />}

      {anyCost && <p className="text-right text-lg font-bold text-ink">Ordered value, pre-tax (CAD): {formatCad(total)}</p>}
      {order.notes && (
        <Card title="Notes">
          <p className="whitespace-pre-wrap text-ink">{order.notes}</p>
        </Card>
      )}
    </div>
  );
}

function CancelLine({ order, line, onChanged }: { order: OrderDetail; line: OrderLineView; onChanged: (o: OrderDetail) => void }) {
  const { api } = useAuthed();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const cancel = useAction(async () => onChanged(await api.orders.cancelLine(order.id, line.id, reason.trim() || null)));
  if (!order.canCancelLines || !canCancelLine(line.status)) return null;
  if (!open)
    return (
      <Button variant="dangerOutline" onClick={() => setOpen(true)} aria-label={`Cancel ${formatLineNo(line.lineNo)}`}>
        Cancel line…
      </Button>
    );
  return (
    <div className="flex flex-col gap-2 py-2">
      <ErrorBanner error={cancel.error} />
      <TextField label={`Why cancel ${formatLineNo(line.lineNo)}? (optional)`} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2">
        <Button variant="danger" busy={cancel.busy} onClick={() => void cancel.run()}>
          Cancel line
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Keep it
        </Button>
      </div>
    </div>
  );
}

function LinesTable({ order, onChanged }: { order: OrderDetail; onChanged: (o: OrderDetail) => void }) {
  const head = ['L#', 'Description', 'Qty', 'Unit', 'Cost code', 'By', 'Required', 'Status', 'Shipping', 'PO #', 'Vendor', 'Vendor ETA', 'Unit cost (pre-tax)', 'Ordered value (pre-tax)', ...order.customColumns.map((c) => c.name), ''];
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-left text-base">
        <thead className="bg-surface-2 text-sm text-muted">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-3 py-2 font-semibold whitespace-nowrap">
                {h || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.id} className={cx('border-t border-line align-top', l.status === 'CANCELLED' && 'text-muted line-through')}>
              <th scope="row" className="px-3 py-2 font-mono text-sm">
                {formatLineNo(l.lineNo)}
              </th>
              <td className="min-w-64 px-3 py-2">
                {l.description}
                {l.offListReason && <span className="block text-xs text-muted">Off-list: {l.offListReason}</span>}
              </td>
              <td className="px-3 py-2 text-right">{formatQty(l.quantity)}</td>
              <td className="px-3 py-2">{l.uom}</td>
              <td className="px-3 py-2">{l.costCode}</td>
              <td className="px-3 py-2">{l.orderedByInitials}</td>
              <td className="px-3 py-2 whitespace-nowrap">{l.requiredOnSite}</td>
              <td className="px-3 py-2 no-underline">
                <Badge tone={statusTone(l.status)}>{LINE_STATUS_LABELS[l.status]}</Badge>
              </td>
              <td className="min-w-48 px-3 py-2 no-underline">
                <ShipmentList shipments={l.shipments} uom={l.uom} />
              </td>
              <td className="px-3 py-2">
                <PoRefs line={l} />
              </td>
              <td className="px-3 py-2">{l.vendorNames.join(', ')}</td>
              <td className="px-3 py-2 whitespace-nowrap">{l.vendorEta}</td>
              <td className="px-3 py-2 text-right">{formatCad(l.unitCost)}</td>
              <td className="px-3 py-2 text-right">{formatCad(l.extendedCost)}</td>
              {order.customColumns.map((c) => (
                <td key={c.id} className="px-3 py-2">
                  {showCustom(l.custom[c.id])}
                </td>
              ))}
              <td className="px-1">
                <CancelLine order={order} line={l} onChanged={onChanged} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LineCards({ order, onChanged }: { order: OrderDetail; onChanged: (o: OrderDetail) => void }) {
  return (
    <ul className="flex flex-col gap-3">
      {order.lines.map((l) => (
        <li key={l.id} className={cx('rounded-xl border border-line bg-surface p-3', l.status === 'CANCELLED' && 'opacity-70')}>
          <div className="flex items-start justify-between gap-2">
            <span className="font-bold text-ink">{formatLineNo(l.lineNo)}</span>
            <Badge tone={statusTone(l.status)}>{LINE_STATUS_LABELS[l.status]}</Badge>
          </div>
          <p className="mt-1 text-lg text-ink">{l.description}</p>
          {l.offListReason && <p className="text-sm text-muted">Off-list: {l.offListReason}</p>}
          <p className="text-ink">
            <strong>
              {formatQty(l.quantity)} {l.uom}
            </strong>
            {l.costCode && ` · ${l.costCode}`} · by {l.orderedByInitials}
            {l.requiredOnSite && ` · needed ${l.requiredOnSite}`}
          </p>
          {(l.poNumbers.length > 0 || l.vendorEta) && (
            <p className="text-sm text-muted">
              {l.poNumbers.length > 0 && (
                <>
                  PO <PoRefs line={l} /> · {l.vendorNames.join(', ')}
                </>
              )}
              {l.vendorEta && ` · ETA ${l.vendorEta}`}
            </p>
          )}
          <ShipmentList shipments={l.shipments} uom={l.uom} />
          {order.customColumns.some((c) => l.custom[c.id] != null) && (
            <p className="text-sm text-muted">
              {order.customColumns
                .filter((c) => l.custom[c.id] != null)
                .map((c) => `${c.name}: ${showCustom(l.custom[c.id])}`)
                .join(' · ')}
            </p>
          )}
          <CancelLine order={order} line={l} onChanged={onChanged} />
        </li>
      ))}
    </ul>
  );
}

/** PO numbers on a line — links to view / download for the job's PM and people who can see POs. */
function PoRefs({ line }: { line: { poNumbers: string[]; poLinks: { id: string; poNumber: string }[] | null } }) {
  const { api } = useAuthed();
  const platform = usePlatform();
  if (!line.poLinks?.length) return <>{line.poNumbers.map(displayPoNumber).join(', ')}</>;
  return (
    <>
      {line.poLinks.map((p, i) => (
        <span key={p.id}>
          {i > 0 && ', '}
          <Link href={paths.po(p.id)} className="text-brand-ink underline">
            {displayPoNumber(p.poNumber)}
          </Link>{' '}
          <button
            type="button"
            className="text-xs text-muted underline"
            aria-label={`Download ${poRef(p.poNumber)}`}
            onClick={async () => platform.files.saveFile(poFileName(p.poNumber), await api.purchaseOrders.pdf(p.id))}
          >
            PDF
          </button>
        </span>
      ))}
    </>
  );
}
