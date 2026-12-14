'use client';

import { useEffect, useRef, useState } from 'react';
import { VOICE_MEMORY_FIELDS, type VoiceMemoryField, type VoiceMemoryInput, type VoiceMemoryView } from '../models';
import { paths } from '../routes';
import { Button, Card, Checkbox, ConfirmDialog, EmptyState, ErrorBanner, Notice, PageHeader, PageLoading, SelectField, TextField } from '../ui/components';
import { useAction, useAsync } from '../ui/hooks';
import { useAuthed } from '../ui/session';

// ---------------------------------------------------------------------------
// "My voice words": what voice has learned about how this person talks (their shorthand,
// trade names, job and vendor names, and the fixes they made), and words they teach it.
// Only the person sees their own list. Words only, never recordings.
// ---------------------------------------------------------------------------

const fieldLabel = (f: VoiceMemoryField) => VOICE_MEMORY_FIELDS.find((x) => x.key === f)?.label ?? f;
const fieldOptions = VOICE_MEMORY_FIELDS.map((f) => ({ value: f.key, label: f.label }));
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });

export function VoiceWordsScreen() {
  const { api } = useAuthed();
  const list = useAsync(() => api.ai.voiceMemory.list(), [api]);
  const blank: VoiceMemoryInput = { heard: '', meant: '', field: 'any' };
  const [form, setForm] = useState<VoiceMemoryInput>(blank);
  const [confirmAll, setConfirmAll] = useState(false);
  const [msg, setMsg] = useState('');
  // Keyboard / screen-reader focus after a word is deleted: the next word's Change button, or the list heading.
  const listHeading = useRef<HTMLSpanElement>(null);
  const focusAfterDelete = (nextId: string | null) =>
    requestAnimationFrame(() => {
      const next = nextId ? document.querySelector<HTMLElement>(`[data-word-change="${CSS.escape(nextId)}"]`) : null;
      (next ?? listHeading.current)?.focus();
    });

  const add = useAction(async () => {
    await api.ai.voiceMemory.add(form);
    setForm(blank);
    setMsg('Added. Voice will use it from now on.');
    await list.reload();
  });
  const setLearn = useAction(async (learn: boolean) => {
    await api.ai.voiceMemory.setLearn(learn);
    setMsg(learn ? 'Bowron will learn from your corrections.' : 'Bowron won’t learn from your corrections. The words below are still used until you delete them.');
    await list.reload();
  });
  const removeAll = useAction(async () => {
    const r = await api.ai.voiceMemory.removeAll();
    setConfirmAll(false);
    setMsg(`Deleted ${r.deleted} word${r.deleted === 1 ? '' : 's'}.`);
    await list.reload();
  });

  if (!list.data && list.loading) return <PageLoading />;
  const words = list.data?.words ?? [];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader back={paths.account()} title="My voice words" subtitle="How you talk, so voice gets your orders right" />
      <Notice tone="ok">
        Only you see this list. Bowron keeps words, not your voice: no recordings are stored. It learns when you fix something voice filled in (for example
        “25 mil bar” → “25M rebar”), and from words you add here. Delete any of them, or all of them, at any time.
      </Notice>
      {/* Always on the page, so screen readers announce each new message. */}
      <p role="status" className={msg ? 'text-ink' : 'sr-only'}>
        {msg}
      </p>
      <ErrorBanner error={list.error} onRetry={list.reload} />

      <Card title="Learning">
        <Checkbox
          label="Learn from my corrections"
          description="When you change something voice filled in and save, Bowron remembers what you meant."
          checked={list.data?.learn ?? true}
          disabled={setLearn.busy || !list.data}
          onChange={(v) => void setLearn.run(v)}
        />
        <ErrorBanner error={setLearn.error} />
      </Card>

      <Card title="Teach a word">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setMsg('');
            void add.run();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField label="When I say" placeholder="the bridge job" maxLength={200} value={form.heard} onChange={(e) => setForm({ ...form, heard: e.target.value })} />
            <TextField label="I mean" placeholder="Riverside Bridge Abutments" maxLength={300} value={form.meant} onChange={(e) => setForm({ ...form, meant: e.target.value })} />
            <SelectField label="For" value={form.field} onChange={(e) => setForm({ ...form, field: e.target.value as VoiceMemoryField })} options={fieldOptions} />
          </div>
          <ErrorBanner error={add.error} />
          <Button type="submit" className="mt-2" variant="secondary" busy={add.busy} disabled={!form.heard.trim() || !form.meant.trim()}>
            Add word
          </Button>
        </form>
      </Card>

      <Card
        title={
          <span ref={listHeading} tabIndex={-1} className="rounded outline-none focus-visible:ring-2 focus-visible:ring-brand">
            What Bowron has learned ({words.length})
          </span>
        }
      >
        {words.length === 0 ? (
          <EmptyState title="Nothing yet">Use 🎤 Talk on an order list and fix anything it gets wrong, or add a word above.</EmptyState>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {words.map((w, i) => (
              <WordRow key={w.id} word={w} onChanged={list.reload} onDeleted={() => focusAfterDelete(words[i + 1]?.id ?? words[i - 1]?.id ?? null)} />
            ))}
          </ul>
        )}
        {words.length > 0 && (
          <Button className="mt-3" variant="dangerOutline" onClick={() => setConfirmAll(true)}>
            Delete all my voice words…
          </Button>
        )}
      </Card>

      <ConfirmDialog
        open={confirmAll}
        title="Delete all your voice words?"
        tone="danger"
        confirmLabel="Delete them all"
        cancelLabel="Keep them"
        busy={removeAll.busy}
        error={removeAll.error}
        onConfirm={() => void removeAll.run()}
        onCancel={() => setConfirmAll(false)}
      >
        All {words.length} word{words.length === 1 ? '' : 's'} Bowron learned about how you talk are deleted. Voice starts learning again from your next corrections (unless learning is off).
      </ConfirmDialog>
    </div>
  );
}

function WordRow({ word, onChanged, onDeleted }: { word: VoiceMemoryView; onChanged: () => Promise<void>; onDeleted: () => void }) {
  const { api } = useAuthed();
  const [editing, setEditing] = useState<VoiceMemoryInput | null>(null);
  // Focus follows the row: the first field when it opens for a change, its Change button after Save or Cancel.
  const firstField = useRef<HTMLInputElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const isEditing = editing !== null;
  useEffect(() => {
    if (isEditing) firstField.current?.focus();
    else if (wasEditing.current) changeButton.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);
  const save = useAction(async () => {
    await api.ai.voiceMemory.update(word.id, editing!);
    setEditing(null);
    await onChanged();
  });
  const remove = useAction(async () => {
    await api.ai.voiceMemory.remove(word.id);
    await onChanged();
    onDeleted();
  });

  if (editing)
    return (
      <li className="py-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField ref={firstField} label="When I say" maxLength={200} value={editing.heard} onChange={(e) => setEditing({ ...editing, heard: e.target.value })} />
          <TextField label="I mean" maxLength={300} value={editing.meant} onChange={(e) => setEditing({ ...editing, meant: e.target.value })} />
          <SelectField label="For" value={editing.field} onChange={(e) => setEditing({ ...editing, field: e.target.value as VoiceMemoryField })} options={fieldOptions} />
        </div>
        <ErrorBanner error={save.error} />
        <div className="mt-2 flex gap-2">
          <Button busy={save.busy} disabled={!editing.heard.trim() || !editing.meant.trim()} onClick={() => void save.run()}>
            Save
          </Button>
          <Button variant="secondary" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
      </li>
    );

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <span className="min-w-0 flex-1 text-ink">
        <span className="font-semibold break-words">“{word.heard}”</span> → <span className="break-words">{word.meant}</span>
        <span className="block text-sm text-muted">
          {fieldLabel(word.field)} · {word.source === 'taught' ? 'you added it' : 'learned from a fix'} · used {word.uses} time{word.uses === 1 ? '' : 's'} · last used {shortDate(word.lastUsedAt)}
        </span>
      </span>
      <span className="flex gap-2">
        <Button ref={changeButton} data-word-change={word.id} variant="secondary" aria-label={`Change “${word.heard}”`} onClick={() => setEditing({ heard: word.heard, meant: word.meant, field: word.field })}>
          Change
        </Button>
        <Button variant="dangerOutline" aria-label={`Delete “${word.heard}”`} busy={remove.busy} onClick={() => void remove.run()}>
          Delete
        </Button>
      </span>
      <ErrorBanner error={remove.error} />
    </li>
  );
}
