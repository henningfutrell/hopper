// The forms of Settings → Workflows (issue #3178 part 7, design.md "Workflows: pipeline and judge-and-verify"): a definition to
// save, the begin of an instance of a saved definition, and a session message to a job. Each sends what the person typed; the
// daemon checks it again and says why it refuses.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { jsonObjectOf } from '@/model/workflows';

function Field({ label, value, onChange, off, placeholder, width = 'w-72' }: { label: string; value: string; onChange: (v: string) => void; off: boolean; placeholder?: string; width?: string }) {
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-32">{label}</span>
      <Input className={`h-8 ${width}`} aria-label={label} disabled={off} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Json({ label, value, onChange, off, rows }: { label: string; value: string; onChange: (v: string) => void; off: boolean; rows: number }) {
  return (
    <label className="flex flex-wrap items-start gap-2">
      <span className="min-w-32 pt-2">{label}</span>
      <Textarea className="max-w-xl font-mono text-xs" aria-label={label} rows={rows} disabled={off} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const Problem = ({ text }: { text?: string }) => (text ? <p role="alert" className="text-xs text-destructive">{text}</p> : null);

/** A definition to save, as JSON: a pipeline or a judge-and-verify. */
export function DefinitionForm({ start, busy, onSave, onCancel }: { start: string; busy: boolean; onSave: (definition: Record<string, unknown>) => void; onCancel: () => void }) {
  const [text, setText] = useState(start);
  const read = jsonObjectOf(text);
  return (
    <div data-slot="workflow-definition-form" className="space-y-2 rounded-md border p-3 text-sm">
      <Json label="Definition" value={text} onChange={setText} off={busy} rows={12} />
      <p className="text-xs text-muted-foreground">
        A pipeline: {'{ "kind": "pipeline", "name", "stages": [...] }'}, its stages in order. A judge-and-verify: {'{ "kind": "judge-verify", "name", "workers": [...], "judge", "maxRounds" }'}.
        Each stage: {'{ "name", "runner": "job", "input": { "brief" } }'}. Saved again with a change, it is a new version; the versions before stay.
      </p>
      <Problem text={read.ok ? undefined : read.error} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !read.ok} onClick={() => { if (read.ok) onSave(read.value); }}>Save</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

export interface BeginAsk { key: string; version?: string; input: Record<string, unknown> }

/** The begin of an instance of a saved definition: its key, a version (else the newest) and its input. */
export function BeginForm({ busy, onBegin, onCancel }: { busy: boolean; onBegin: (ask: BeginAsk) => void; onCancel: () => void }) {
  const [key, setKey] = useState('');
  const [version, setVersion] = useState('');
  const [input, setInput] = useState('');
  const read = jsonObjectOf(input);
  const ok = read.ok && key.trim() !== '';
  return (
    <div data-slot="workflow-begin-form" className="mt-2 space-y-2 rounded-md border p-3 text-sm">
      <Field label="Key" value={key} onChange={setKey} off={busy} placeholder="release-12" />
      <Field label="Version" value={version} onChange={setVersion} off={busy} placeholder="the newest" width="w-48" />
      <Json label="Input" value={input} onChange={setInput} off={busy} rows={4} />
      <p className="text-xs text-muted-foreground">One instance per key: a begin with a key used before answers that instance. The input (a JSON object) goes to the first stage.</p>
      <Problem text={read.ok ? undefined : read.error} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !ok} onClick={() => { if (read.ok) onBegin({ key: key.trim(), ...(version.trim() ? { version: version.trim() } : {}), input: read.value }); }}>Begin instance</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

export interface SendAsk { to: string; key: string; text: string; wake: boolean }

/** A session message to a job: once per key, delivered when the job's session goes on. */
export function SessionSendForm({ busy, wakeOn, onSend }: { busy: boolean; wakeOn: boolean; onSend: (ask: SendAsk) => Promise<boolean> }) {
  const [to, setTo] = useState('');
  const [key, setKey] = useState('');
  const [text, setText] = useState('');
  const [wake, setWake] = useState(false);
  const ok = to.trim() !== '' && key.trim() !== '' && text.trim() !== '';
  const send = async () => { if (await onSend({ to: to.trim(), key: key.trim(), text, wake })) { setKey(''); setText(''); } };
  return (
    <div data-slot="session-send-form" className="space-y-2 text-sm">
      <Field label="Job" value={to} onChange={setTo} off={busy} placeholder="the job's id" />
      <Field label="Message key" value={key} onChange={setKey} off={busy} placeholder="handoff-1" />
      <label className="flex flex-wrap items-start gap-2">
        <span className="min-w-32 pt-2">Message</span>
        <Textarea className="max-w-xl" aria-label="Message" rows={3} disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-32">Wake the job</span>
        <Switch checked={wake} disabled={busy || !wakeOn} aria-label="Wake the job" onCheckedChange={setWake} />
      </label>
      <p className="text-xs text-muted-foreground">
        The message waits on the job until its session goes on, on any machine. The same key again sends nothing twice. A new job of its item does not get it.
        {wakeOn ? ' Wake picks up a parked job or ends its own wait.' : ' Waking is off: the message waits for the job\'s next natural wake.'}
      </p>
      <Button size="sm" disabled={busy || !ok} onClick={() => void send()}>Send</Button>
    </div>
  );
}
