import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MotionIcon } from './icons';
import { AGENT_PROMPT_EVENT, agentStatus, type AgentPromptDetail } from './agentChat';
import { sessionPath } from '../../../shared/workspace-url';
import styles from './AgentChatPanel.module.css';

type Message = { role: 'user' | 'assistant'; text: string; at: number };
type Conversation = {
  id: string; projectId?: string; sessionId?: string; state: 'idle' | 'running' | 'error';
  messages: Message[]; events: { kind: string; text: string; at: number }[];
  effects: { createdProjectId?: string; changedProjectId?: string; downloadUrl?: string; exportJobId?: string };
  changeCounter: number;
};

const STORAGE_KEY = 'openmotion-agent-conversation';
const POLL_MS = 1500;
const MODEL_KEY = 'openmotion-agent-model';
function readModel(): string { try { return localStorage.getItem(MODEL_KEY) ?? ''; } catch { return ''; } }
const examples = ['Poné mi nombre en el título', 'Cambiá los colores a rosa', 'Que dure 10 segundos', 'Quiero descargar el video'];

// Replies may use light markdown; show **bold** as bold and drop other markers.
function ReplyText({ text }: { text: string }) {
  const clean = text.replace(/^#{1,6}\s+/gm, '').replace(/`([^`]+)`/g, '$1');
  return <>{clean.split(/(\*\*[^*]+\*\*)/g).map((part, index) => part.startsWith('**') && part.endsWith('**') && part.length > 4
    ? <strong key={index}>{part.slice(2, -2)}</strong> : part)}</>;
}

function readStored(): string | null { try { return sessionStorage.getItem(STORAGE_KEY); } catch { return null; } }
function writeStored(id: string | null) { try { if (id) sessionStorage.setItem(STORAGE_KEY, id); else sessionStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ } }

async function agentRequest(path: string, init?: RequestInit): Promise<Conversation> {
  const response = await fetch('/motion-api/agent/' + path, { cache: 'no-store', ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'No pude conectar con el asistente'), { status: response.status });
  return data.conversation as Conversation;
}

/** Floating in-app AI helper: chats with the server agent, which edits the current project. */
export function AgentChatPanel({ projectId }: { projectId?: string }) {
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [error, setError] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const conversationId = useRef<string | null>(readStored());
  const seenChanges = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const running = conversation?.state === 'running';

  useEffect(() => { void agentStatus().then(info => {
    setAvailable(info.configured); const list = info.models ?? []; setModels(list);
    const saved = readModel(); setModel(saved && list.includes(saved) ? saved : info.model ?? '');
  }); }, []);
  const pickModel = (value: string) => { setModel(value); try { localStorage.setItem(MODEL_KEY, value); } catch { /* storage unavailable */ } };

  // Restore a conversation from this tab after a reload (e.g. after the agent created a project).
  useEffect(() => {
    if (!available || !conversationId.current) return;
    agentRequest('conversations/' + conversationId.current).then(value => {
      seenChanges.current = value.changeCounter; setConversation(value);
      if (value.state === 'running' || value.messages.length) setOpen(true);
    }).catch(() => { conversationId.current = null; writeStored(null); });
  }, [available]);

  const applyEffects = useCallback((value: Conversation) => {
    if (seenChanges.current === null) { seenChanges.current = value.changeCounter; return; }
    if (value.changeCounter === seenChanges.current) return;
    seenChanges.current = value.changeCounter;
    const created = value.effects.createdProjectId;
    if (created && created !== projectId && value.sessionId) { window.location.assign(sessionPath(value.sessionId, created)); return; }
    // Saved edits reach the open editor through its file-change sync; reload only when the project
    // shown here is not the one that changed.
    if (value.effects.changedProjectId && value.effects.changedProjectId !== projectId && value.sessionId) window.location.assign(sessionPath(value.sessionId, value.effects.changedProjectId));
  }, [projectId]);

  useEffect(() => {
    if (!running || !conversation) return;
    const timer = setInterval(() => {
      agentRequest('conversations/' + conversation.id).then(value => {
        setConversation(value);
        if (value.state !== 'running') applyEffects(value);
      }).catch(err => setError((err as Error).message));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, conversation?.id, applyEffects]);

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [conversation?.messages.length, conversation?.events.length, open]);

  const send = useCallback(async (text: string) => {
    const value = text.trim();
    if (!value || running) return;
    setError(''); setOpen(true);
    try {
      const started = await agentRequest('chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: value, conversationId: conversationId.current ?? undefined, projectId: projectId ?? undefined, model: model || undefined }) });
      conversationId.current = started.id; writeStored(started.id);
      if (seenChanges.current === null) seenChanges.current = started.changeCounter;
      setConversation(started); setDraft('');
    } catch (err) {
      if ((err as { status?: number }).status === 404 && conversationId.current) { conversationId.current = null; writeStored(null); return send(value); }
      setError((err as Error).message);
    }
  }, [projectId, running, model]);

  // Other parts of the Studio (element and timeline edit prompts, templates) send here.
  useEffect(() => {
    const listener = (event: Event) => { const detail = (event as CustomEvent<AgentPromptDetail>).detail; if (detail?.text) void send(detail.text); };
    window.addEventListener(AGENT_PROMPT_EVENT, listener);
    return () => window.removeEventListener(AGENT_PROMPT_EVENT, listener);
  }, [send]);

  useEffect(() => { if (open) requestAnimationFrame(() => inputRef.current?.focus()); }, [open]);

  if (!available) return null;
  const stop = () => { if (conversation) void agentRequest(`conversations/${conversation.id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(setConversation).catch(() => {}); };
  const restart = () => { conversationId.current = null; writeStored(null); seenChanges.current = null; setConversation(null); setError(''); };
  const lastEvent = conversation?.events.filter(event => event.kind !== 'reply').at(-1);
  const download = conversation?.state !== 'running' ? conversation?.effects.downloadUrl : undefined;

  if (!open) return <Button variant="plain" className={`om-button ${styles.launcher}`} data-primary onClick={() => setOpen(true)} aria-label="Abrir asistente">
    <MotionIcon name="sparkles" size={18} />Pedirle cambios a la IA
  </Button>;

  return <section className={styles.panel} role="dialog" aria-label="Asistente de video">
    <header className={styles.header}>
      <div className={styles.title}><MotionIcon name="sparkles" size={18} /><span>Asistente</span></div>
      <div className={styles.headerActions}>
        {conversation && !running && <Button variant="plain" className="om-text-link" onClick={restart}>Nueva charla</Button>}
        <IconButton variant="plain" className={styles.close} onClick={() => setOpen(false)} aria-label="Cerrar" icon={<MotionIcon name="close" size={16} />} />
      </div>
    </header>
    <div className={styles.messages} ref={listRef} aria-live="polite">
      {!conversation?.messages.length && <div className={styles.intro}>
        <p>Contame qué querés cambiar del video, con tus palabras. Por ejemplo:</p>
        <div className={styles.examples}>{examples.map(example => <Button key={example} variant="plain" className={`om-button ${styles.example}`} onClick={() => void send(example)}>{example}</Button>)}</div>
      </div>}
      {conversation?.messages.map((message, index) => <div key={index} className={message.role === 'user' ? styles.user : styles.assistant}>
        {message.role === 'user' ? (message.text.length > 600 ? message.text.slice(0, 600) + '…' : message.text) : <ReplyText text={message.text} />}
      </div>)}
      {running && <div className={styles.progress} role="status"><span className={styles.dot} aria-hidden="true" />{lastEvent?.text ?? 'Pensando'}…</div>}
      {download && <a className={`om-button ${styles.download}`} data-primary href={download} download><MotionIcon name="download" size={16} />Descargar el video</a>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
    {models.length > 1 && <div className={styles.modelRow}><label>Modelo de IA <select aria-label="Modelo de IA" data-testid="agent-model-select" className={styles.modelSelect} value={model} disabled={running} onChange={event => pickModel(event.target.value)}>{models.map(id => <option key={id} value={id}>{id}</option>)}</select></label></div>}
    <form className={styles.composer} onSubmit={event => { event.preventDefault(); void send(draft); }}>
      <textarea ref={inputRef} className={styles.input} rows={2} value={draft} placeholder="Escribí lo que querés cambiar…" disabled={running}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(draft); } }} aria-label="Mensaje" />
      {running
        ? <Button variant="plain" type="button" className="om-button" onClick={stop}>Frenar</Button>
        : <IconButton variant="plain" type="submit" className={`om-button ${styles.send}`} data-primary disabled={!draft.trim()} aria-label="Enviar" icon={<MotionIcon name="arrow-up" size={18} />} />}
    </form>
  </section>;
}
