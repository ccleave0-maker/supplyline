'use client';

import { useState } from 'react';
import { can } from '../permissions';
import { Button, Card, ErrorBanner, TextField } from '../ui/components';
import { fieldError, useAction, useAsync } from '../ui/hooks';
import { useAuthed } from '../ui/session';

/** Cost code list for a company (siteId omitted) or the extra codes for one job. */
export function CostCodesCard({ companyId, siteId }: { companyId: string; siteId?: string }) {
  const { api, me } = useAuthed();
  const editable = can(me.user, 'costcode:manage');
  const codes = useAsync(() => api.costCodes.list(companyId, siteId), [api, companyId, siteId]);
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<{ id: string; description: string; category: string } | null>(null);
  const add = useAction(async () => {
    await api.costCodes.create(companyId, { code, description: description || null, category: category.trim() || null, siteId: siteId ?? null });
    setCode('');
    setDescription('');
    setCategory('');
    await codes.reload();
  });
  const save = useAction(async () => {
    if (!editing) return;
    await api.costCodes.update(companyId, editing.id, { description: editing.description.trim() || null, category: editing.category.trim() || null });
    setEditing(null);
    await codes.reload();
  });
  const remove = useAction(async (id: string) => {
    await api.costCodes.remove(companyId, id);
    await codes.reload();
  });

  const list = (codes.data ?? []).filter((c) => (siteId ? true : c.siteId === null));
  // Categories already in use, offered while typing (Materials, Subcontract, Equipment…).
  const categories = [...new Set((codes.data ?? []).map((c) => c.category).filter((c): c is string => !!c))].sort();
  const listId = `cost-categories-${siteId ?? companyId}`;

  return (
    <Card title={siteId ? 'Cost codes for this job' : 'Cost codes (all jobs)'}>
      <p className="mb-3 text-muted">
        {siteId
          ? 'Company-wide codes plus any extra codes just for this job.'
          : 'When this list has codes, order lines must use one of them. With no codes, any code can be typed.'}
      </p>
      <ErrorBanner error={codes.error ?? remove.error ?? save.error} />
      <datalist id={listId}>
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {list.length === 0 ? (
        <p className="text-muted">No cost codes yet.</p>
      ) : (
        <ul className="mb-3 divide-y divide-line">
          {list.map((c) => (
            <li key={c.id} className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-1">
              {editing?.id === c.id ? (
                <form
                  className="flex w-full flex-col gap-2 sm:flex-row sm:items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save.run();
                  }}
                >
                  <strong className="self-center sm:w-24">{c.code}</strong>
                  <div className="flex-1">
                    <TextField label="Description" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
                  </div>
                  <div className="sm:w-48">
                    <TextField label="Category" list={listId} value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} />
                  </div>
                  <Button type="submit" busy={save.busy}>
                    Save
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <>
                  <span className="text-ink">
                    <strong>{c.code}</strong>
                    {c.description && ` — ${c.description}`}
                    {c.category && <span className="text-sm text-muted"> · {c.category}</span>}
                    {siteId && c.siteId === null && <span className="text-sm text-muted"> (company-wide)</span>}
                  </span>
                  {editable && (!siteId || c.siteId === siteId) && (
                    <span className="flex gap-2">
                      <Button variant="secondary" aria-label={`Edit cost code ${c.code}`} onClick={() => setEditing({ id: c.id, description: c.description ?? '', category: c.category ?? '' })}>
                        Edit
                      </Button>
                      <Button variant="dangerOutline" aria-label={`Remove cost code ${c.code}`} onClick={() => void remove.run(c.id)}>
                        Remove
                      </Button>
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form
          className="flex flex-col gap-3 border-t border-line pt-3 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void add.run();
          }}
        >
          <div className="sm:w-40">
            <TextField label="Code" value={code} onChange={(e) => setCode(e.target.value)} error={fieldError(add.error, 'code')} />
          </div>
          <div className="flex-1">
            <TextField label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="sm:w-48">
            <TextField label="Category (optional)" list={listId} hint="For reports, e.g. Materials" value={category} onChange={(e) => setCategory(e.target.value)} />
          </div>
          <Button type="submit" disabled={!code.trim()} busy={add.busy}>
            Add code
          </Button>
        </form>
      )}
      {add.error && !fieldError(add.error, 'code') ? <ErrorBanner error={add.error} /> : null}
    </Card>
  );
}
