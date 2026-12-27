import { useEffect, useRef, useState } from 'react';

type Profile = { user_id: string; diet: string; allergens: string[]; city: string; address: string; budget_paise: number };
type CartItem = { id: string; name: string; quantity: number; price: number; line_total: number; spice: number; allergens: string[] | null };
type Cart = { version: number; items: CartItem[]; restaurant: { id: string; name: string; is_open: boolean } | null; subtotal: number; delivery_fee: number; service_fee: number; total: number; budget: number; eta_minutes: number | null };
type Trace = { tool: string; input: unknown; output: unknown };
type Order = { id: string; status: string; total: number; events: { status: string; at: string }[] };
type Message = { role: 'user' | 'assistant'; text: string; trace?: Trace[]; at: number };
const money = (value: number) => `₹${value.toFixed(2).replace(/\.00$/, '')}`;

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'include', ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.code || 'Request failed');
  return body as T;
}

function AuthScreen({ onReady }: { onReady: (profile: Profile) => void }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [diet, setDiet] = useState('veg');
  const [allergens, setAllergens] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [address, setAddress] = useState('');
  const [budget, setBudget] = useState('500');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const body = mode === 'login' ? { email, password } : { email, password, diet, allergens: allergens.split(',').map(x => x.trim()).filter(Boolean), city, address, budget: Number(budget) };
      const result = await api<{ profile: Profile }>(`/api/auth/${mode}`, { method: 'POST', body: JSON.stringify(body) });
      onReady(result.profile);
    } catch (e) { setError(e instanceof Error ? e.message : 'Sign in failed'); }
    finally { setBusy(false); }
  }
  return <main className="auth-shell">
    <div className="auth-story"><div className="brand-mark">✳</div><p className="eyebrow">TWIGGY GENIE</p><h1>Good food, <em>your way.</em></h1><p>Tell Genie what you are craving. Your diet, allergens, budget, and order confirmation stay in your hands.</p><div className="story-card">“Something spicy under ₹300, vegetarian, no peanuts.”<span>Genie finds a safe match and shows the full cart before ordering.</span></div></div>
    <form className="auth-card" onSubmit={submit}><div className="card-top"><span className="logo-small">✳</span><span>Twiggy</span></div><h2>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h2><p className="muted">{mode === 'signup' ? 'Set your food preferences once.' : 'Continue your conversation with Genie.'}</p>
      <label>Email<input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" /></label>
      <label>Password<input type="password" required minLength={mode === 'signup' ? 8 : 1} value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 8 characters" /></label>
      {mode === 'signup' && <><div className="form-grid"><label>Diet<select value={diet} onChange={e => setDiet(e.target.value)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non vegetarian</option></select></label><label>City<select value={city} onChange={e => setCity(e.target.value)}>{['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'].map(x => <option key={x}>{x}</option>)}</select></label></div>
      <label>Allergens <small>comma separated</small><input value={allergens} onChange={e => setAllergens(e.target.value)} placeholder="peanut, dairy" /></label>
      <div className="form-grid"><label>Delivery address<input value={address} onChange={e => setAddress(e.target.value)} placeholder="Street and area" /></label><label>Budget (₹)<input type="number" min="1" required value={budget} onChange={e => setBudget(e.target.value)} /></label></div></>}
      {error && <p className="error">{error}</p>}<button className="primary full" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}</button>
      <p className="switch">{mode === 'signup' ? 'Already have an account?' : 'New to Twiggy?'} <button type="button" onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setError(''); }}>{mode === 'signup' ? 'Sign in' : 'Create account'}</button></p>
    </form>
  </main>;
}

async function asWav(recording: Blob): Promise<Blob> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await recording.arrayBuffer());
    const bytes = new ArrayBuffer(44 + decoded.length * 2);
    const view = new DataView(bytes);
    const write = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    write(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); write(8, 'WAVE');
    write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); view.setUint32(24, decoded.sampleRate, true);
    view.setUint32(28, decoded.sampleRate * 2, true); view.setUint16(32, 2, true);
    view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, decoded.length * 2, true);
    for (let i = 0; i < decoded.length; i++) {
      let sample = 0;
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) sample += decoded.getChannelData(channel)[i];
      sample = Math.max(-1, Math.min(1, sample / decoded.numberOfChannels));
      view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return new Blob([bytes], { type: 'audio/wav' });
  } finally { await context.close(); }
}

function VoiceButton({ onText, onError, disabled, serverAvailable }: { onText: (text: string) => void; onError: (message: string) => void; disabled: boolean; serverAvailable: boolean }) {
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const recognition = useRef<any>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelled = useRef(false);
  const canRecord = serverAvailable && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined';
  const canRecognize = Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const supported = canRecord || canRecognize;
  useEffect(() => () => {
    cancelled.current = true;
    if (timeout.current) clearTimeout(timeout.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
    recognition.current?.abort();
    stream.current?.getTracks().forEach(track => track.stop());
  }, []);
  function release() {
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  }
  async function startRecording() {
    setState('starting');
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled.current) { release(); return; }
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      const instance = new MediaRecorder(stream.current, preferred ? { mimeType: preferred } : undefined);
      recorder.current = instance;
      const chunks: BlobPart[] = [];
      instance.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      let failed = false;
      instance.onerror = () => { failed = true; release(); setState('idle'); onError('Microphone recording failed. Please try again.'); };
      instance.onstop = async () => {
        release();
        if (failed || cancelled.current) { recorder.current = null; return; }
        setState('transcribing');
        try {
          if (!chunks.length) throw new Error('No audio was recorded. Please try again.');
          let recording = new Blob(chunks, { type: instance.mimeType });
          if (!/^audio\/(webm|ogg|wav)/.test(recording.type)) recording = await asWav(recording);
          const response = await fetch('/api/voice/transcribe', { method: 'POST', credentials: 'include', headers: { 'Content-Type': recording.type }, body: recording });
          const result = await response.json();
          if (!response.ok) throw new Error(result.message || 'Could not transcribe the recording.');
          if (!cancelled.current) onText(result.text);
        } catch (error) { if (!cancelled.current) onError(error instanceof Error ? error.message : 'Could not transcribe the recording.'); }
        finally { recorder.current = null; if (!cancelled.current) setState('idle'); }
      };
      instance.start();
      setState('recording');
      timeout.current = setTimeout(() => { if (instance.state === 'recording') instance.stop(); }, 30000);
    } catch (error) {
      release(); setState('idle');
      const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError');
      onError(denied ? 'Microphone permission was denied. Allow microphone access for this site in your browser settings.' : 'Could not start the microphone. Check your browser permissions and input device.');
    }
  }
  function startRecognition() {
    const Constructor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const instance = new Constructor(); recognition.current = instance;
    instance.lang = 'en-IN'; instance.interimResults = false; instance.maxAlternatives = 1;
    instance.onresult = (event: any) => { onText(event.results[0][0].transcript); setState('idle'); };
    instance.onerror = (event: any) => {
      setState('idle');
      onError(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'Microphone permission was denied. Allow microphone access for this site in your browser settings.' : event.error === 'no-speech' ? 'No speech was detected. Try again.' : `Speech recognition failed (${event.error || 'unknown error'}).`);
    };
    instance.onend = () => { recognition.current = null; setState('idle'); };
    try { instance.start(); setState('recording'); } catch { setState('idle'); onError('Could not start speech recognition. Check your browser permissions.'); }
  }
  function toggle() {
    if (state === 'recording') { if (recorder.current?.state === 'recording') recorder.current.stop(); else recognition.current?.stop(); return; }
    if (state === 'starting' || state === 'transcribing') return;
    onError('');
    if (canRecord) void startRecording(); else if (canRecognize) startRecognition();
  }
  const label = state === 'recording' ? 'Stop recording' : state === 'starting' ? 'Waiting for microphone permission' : state === 'transcribing' ? 'Transcribing your voice' : supported ? 'Speak your order' : 'Voice input needs a supported browser or Gemini API key';
  return <button type="button" className={`mic ${state === 'recording' ? 'listening' : ''}`} onClick={toggle} disabled={disabled || !supported || state === 'starting' || state === 'transcribing'} title={label} aria-label={label}>{state === 'recording' ? '◉' : state === 'starting' || state === 'transcribing' ? '…' : '🎙'}</button>;
}

function ChatApp({ profile, onLogout }: { profile: Profile; onLogout: () => void }) {
  const [messages, setMessages] = useState<Message[]>([{ role: 'assistant', text: `Hi! I’m Genie. Tell me what you would like in ${profile.city}, and I’ll check your preferences before adding anything to your cart.`, at: Date.now() }]);
  const [draft, setDraft] = useState('');
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showTrace, setShowTrace] = useState(true);
  const [agentMode, setAgentMode] = useState<'gemini' | 'local-fallback' | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const refresh = () => api<Cart>('/api/cart').then(setCart).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { api<{ mode: 'gemini' | 'local-fallback' }>('/api/agent/status').then(result => setAgentMode(result.mode)).catch(() => {}); }, []);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, busy]);
  useEffect(() => {
    if (!order || ['DELIVERED', 'CANCELLED'].includes(order.status)) return;
    const timer = setInterval(() => api<Order>(`/api/orders/${order.id}`).then(setOrder).catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [order?.id, order?.status]);
  async function send(text = draft) {
    const message = text.trim(); if (!message || busy) return;
    setDraft(''); setError(''); setBusy(true); setMessages(prev => [...prev, { role: 'user', text: message, at: Date.now() }, { role: 'assistant', text: '', trace: [], at: Date.now() }]);
    try {
      const response = await fetch('/api/chat/stream', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) });
      if (!response.ok || !response.body) throw new Error('Chat connection failed');
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      const updateLast = (change: (m: Message) => Message) => setMessages(prev => {
        const copy = [...prev], last = copy.length - 1; copy[last] = change(copy[last]); return copy;
      });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const event = frame.match(/^event: (.+)$/m)?.[1];
          const raw = frame.match(/^data: (.+)$/m)?.[1];
          if (!event || !raw) continue;
          const data = JSON.parse(raw);
          if (event === 'text') updateLast(m => ({ ...m, text: m.text + String(data) }));
          if (event === 'tool') updateLast(m => ({ ...m, trace: [...(m.trace || []), data as Trace] }));
          if (event === 'done') {
            const result = data as { reply: string; trace: Trace[]; cart: Cart; order?: Order };
            updateLast(m => ({ ...m, text: result.reply, trace: result.trace }));
            setCart(result.cart); if (result.order) setOrder(result.order);
          }
          if (event === 'error') throw new Error(data.message || 'Genie could not respond');
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Genie could not respond');
      api<Cart>('/api/cart').then(setCart).catch(() => {});
    }
    finally { setBusy(false); }
  }
  async function remove(item: CartItem) {
    try { setCart(await api<Cart>('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: item.id, quantity: 0 }) })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove item'); }
  }
  async function logout() { await api('/api/auth/logout', { method: 'POST' }); onLogout(); }
  return <div className="app-shell"><header className="topbar"><div className="brand"><span className="brand-icon">✳</span><span>Twiggy <b>Genie</b></span></div><div className="top-actions"><span className="city-pill">⌖ {profile.city}</span><span className="diet-pill">{profile.diet}</span><button className="quiet" onClick={logout}>Sign out</button></div></header>
    <div className="workspace"><section className="chat-column"><div className="chat-heading"><div><p className="eyebrow">YOUR FOOD ASSISTANT · {agentMode === 'gemini' ? 'GEMINI AI' : agentMode === 'local-fallback' ? 'LOCAL DEMO RULES' : 'CONNECTING'}</p><h1>What sounds good?</h1><p>Ask for a dish, a mood, or a budget. Genie checks the details.</p></div><button className="trace-toggle" onClick={() => setShowTrace(!showTrace)}>{showTrace ? 'Hide' : 'Show'} tool calls</button></div>
      <div className="conversation">{messages.map((m, i) => <div className={`message-row ${m.role}`} key={i}><div className="avatar">{m.role === 'assistant' ? '✳' : 'You'}</div><div className="bubble-wrap"><div className="bubble">{m.text}</div>{showTrace && m.trace && m.trace.length > 0 && <details className="trace"><summary>{m.trace.length} tool call{m.trace.length === 1 ? '' : 's'} · view activity</summary>{m.trace.map((t, j) => <div className="trace-line" key={j}><strong>{t.tool}</strong><code>{JSON.stringify(t.input)}</code></div>)}</details>}</div></div>)}{busy && <div className="message-row assistant"><div className="avatar">✳</div><div className="bubble thinking">Genie is checking your options<span className="dots">…</span></div></div>}<div ref={bottom} /></div>
      <div className="composer-area">{error && <div className="error">{error}</div>}<div className="suggestions">{['Spicy veg under ₹300, no peanuts', 'Jain lunch under ₹400', 'Show my cart'].map(x => <button key={x} onClick={() => send(x)} disabled={busy}>{x}</button>)}</div><form className="composer" onSubmit={e => { e.preventDefault(); send(); }}><VoiceButton disabled={busy} serverAvailable={agentMode === 'gemini'} onError={setError} onText={text => setDraft(prev => prev ? `${prev} ${text}` : text)} /><input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Ask Genie what you’re craving…" aria-label="Message Genie" disabled={busy} /><button className="send" type="submit" disabled={busy || !draft.trim()}>Send ↗</button></form><p className="composer-note">Voice input fills the draft. Review it before sending. Orders always need your confirmation.</p></div>
    </section><aside className="sidebar"><div className="sidebar-card profile-card"><p className="eyebrow">YOUR PREFERENCES</p><h3>Made for you</h3><div className="profile-detail"><span>Diet</span><b>{profile.diet}</b></div><div className="profile-detail"><span>Allergens</span><b>{profile.allergens.length ? profile.allergens.join(', ') : 'None listed'}</b></div><div className="profile-detail"><span>Budget</span><b>{money(profile.budget_paise / 100)}</b></div><div className="profile-detail"><span>Address</span><b>{profile.address || 'Not set'}</b></div></div>
      <div className="sidebar-card cart-card"><div className="card-title"><div><p className="eyebrow">LIVE CART</p><h3>Your picks</h3></div><span className="count">{cart?.items.reduce((n, x) => n + x.quantity, 0) || 0}</span></div>{!cart?.items.length ? <div className="empty-cart"><span>◌</span><p>Your cart is waiting for something delicious.</p></div> : <><p className="restaurant-name">{cart.restaurant?.name}</p>{cart.items.map(item => <div className="cart-item" key={item.id}><div><b>{item.name}</b><small>{item.quantity} × {money(item.price)} · Spice {item.spice}/5</small></div><div className="item-end"><b>{money(item.line_total)}</b><button onClick={() => remove(item)} title="Remove item">×</button></div></div>)}<div className="bill"><div><span>Subtotal</span><span>{money(cart.subtotal)}</span></div><div><span>Delivery</span><span>{money(cart.delivery_fee)}</span></div><div><span>Service</span><span>{money(cart.service_fee)}</span></div><div className="total"><b>Total</b><b>{money(cart.total)}</b></div></div><p className="eta">◷ Estimated delivery: {cart.eta_minutes} min</p></>}</div>
      {order && <div className="sidebar-card order-card"><p className="eyebrow">CURRENT ORDER</p><h3>{order.status.replaceAll('_', ' ')}</h3><small>#{order.id.slice(0, 8)} · {money(order.total)}</small><div className="status-list">{order.events.map((event, i) => <div key={i}><span className="status-dot" />{event.status.replaceAll('_', ' ')}</div>)}</div></div>}
      <p className="safety-note">✳ Every dish is checked against your diet and allergens before it enters the cart.</p>
    </aside></div></div>;
}

export default function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => { api<Profile>('/api/profile').then(setProfile).catch(() => {}).finally(() => setLoading(false)); }, []);
  if (loading) return <div className="loading-screen">✳ <span>Loading Twiggy…</span></div>;
  return profile ? <ChatApp profile={profile} onLogout={() => setProfile(null)} /> : <AuthScreen onReady={setProfile} />;
}
