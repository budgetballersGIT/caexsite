import React, { useEffect, useMemo, useState } from 'react';
import { adminFetch } from './utils/api';

const CHUNK = 6; // keep in step with MAX_PER_CALL on the server
const SUPPLIER_CATS = '__supplier__';

const shortUrl = u => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };

// Paste a link from a partner/supplier site (signed in with your own account if it needs one)
// → preview → import. Images are copied to your own image storage.
export default function ImportProductsModal({ onClose, onDone }) {
  const [url, setUrl]             = useState('');
  const [authMode, setAuthMode]   = useState('none');   // none | cookie | password
  const [cookie, setCookie]       = useState('');
  const [username, setUsername]   = useState('');
  const [password, setPassword]   = useState('');
  const [loginUrl, setLoginUrl]   = useState('');
  const [hintProduct, setHintProduct]   = useState('');
  const [hintCategory, setHintCategory] = useState('');
  const [busy, setBusy]           = useState(false);
  const [err, setErr]             = useState(null);
  const [found, setFound]         = useState(null);   // { type, product? | items?, categories? }
  const [picked, setPicked]       = useState([]);     // item urls
  const [categories, setCategories] = useState([]);
  const [brands, setBrands]       = useState([]);
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId]     = useState('');
  const [markupPct, setMarkupPct] = useState('0');
  const [stock, setStock]         = useState('10');
  const [publish, setPublish]     = useState(false);
  const [progress, setProgress]   = useState(null);
  const [results, setResults]     = useState(null);

  useEffect(() => {
    Promise.all([adminFetch('/admin/categories?limit=200'), adminFetch('/admin/brands?limit=200')])
      .then(([c, b]) => { setCategories(c.categories || c || []); setBrands(b.brands || b || []); })
      .catch(() => {});
  }, []);

  const auth = () => {
    if (authMode === 'cookie' && cookie.trim()) return { cookie: cookie.trim() };
    if (authMode === 'password' && username && password) return { username: username.trim(), password, loginUrl: loginUrl.trim() };
    return {};
  };

  const lookup = async e => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true); setErr(null); setFound(null); setResults(null);
    try {
      const d = await adminFetch('/admin/import/preview', {
        method: 'POST',
        body: { url: url.trim(), auth: auth(), hints: { product: hintProduct, category: hintCategory } },
      });
      setFound(d);
      if (d.type === 'list') {
        setPicked(d.items.map(i => i.url));
        setCategoryId(SUPPLIER_CATS);
      } else {
        setPicked([d.product.url]);
        setCategoryId('');
      }
    } catch (e2) { setErr(e2.message); }
    finally { setBusy(false); }
  };

  const groups = useMemo(() => {
    if (!found || found.type !== 'list') return [];
    const map = new Map();
    for (const it of found.items) {
      const k = it.category || 'Uncategorised';
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(it);
    }
    return [...map];
  }, [found]);

  const toggle = u => setPicked(p => (p.includes(u) ? p.filter(x => x !== u) : [...p, u]));
  const toggleGroup = items => {
    const urls = items.map(i => i.url);
    const all = urls.every(u => picked.includes(u));
    setPicked(p => (all ? p.filter(u => !urls.includes(u)) : [...new Set([...p, ...urls])]));
  };

  const runImport = async () => {
    if (!picked.length) return;
    const chosen = found.type === 'list'
      ? found.items.filter(i => picked.includes(i.url))
      : [{ url: found.product.url, category: null }];
    setBusy(true); setErr(null); setResults(null);
    const all = [];
    setProgress({ done: 0, total: chosen.length });
    try {
      for (let i = 0; i < chosen.length; i += CHUNK) {
        const d = await adminFetch('/admin/import/run', {
          method: 'POST',
          body: { items: chosen.slice(i, i + CHUNK), auth: auth(), categoryId, brandId, markupPct, stock, publish },
        });
        all.push(...d.results);
        setProgress({ done: Math.min(i + CHUNK, chosen.length), total: chosen.length });
      }
    } catch (e2) { setErr(e2.message); }
    setResults(all);
    setProgress(null);
    setBusy(false);
    if (all.some(r => r.ok)) onDone && onDone();
  };

  const okCount = results ? results.filter(r => r.ok).length : 0;
  const box = { border: '1px solid #dee2e6', borderRadius: 8, padding: 10, marginBottom: 12 };

  return (
    <div className="admin-modal-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="admin-modal" style={{ maxWidth: 680, width: '94%', maxHeight: '92vh', overflowY: 'auto' }}>
        <div className="admin-modal-title">Import products from a supplier site</div>
        <div style={{ color: '#6c757d', fontSize: 12, marginBottom: 12 }}>
          Paste a product page, a category page, or the catalog page that lists the categories. Only use sites you have permission to reuse.
          Images are copied to your own image storage.
        </div>

        <form onSubmit={lookup}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input className="admin-input" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://supplier.com/catalog" disabled={busy} />
            <button type="submit" className="admin-btn admin-btn-primary" disabled={busy || !url.trim()}>{busy && !found && !progress ? 'Reading…' : 'Find'}</button>
          </div>

          <div style={box}>
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Supplier login (if their catalog needs one)</div>
            <div style={{ display: 'flex', gap: 14, fontSize: 13, marginBottom: 8, flexWrap: 'wrap' }}>
              {[['none', 'No login'], ['cookie', 'Session cookie (most reliable)'], ['password', 'Username & password']].map(([v, l]) => (
                <label key={v} style={{ cursor: 'pointer' }}><input type="radio" checked={authMode === v} onChange={() => setAuthMode(v)} disabled={busy} /> {l}</label>
              ))}
            </div>
            {authMode === 'cookie' && (
              <>
                <textarea className="admin-textarea" rows={2} value={cookie} onChange={e => setCookie(e.target.value)} disabled={busy}
                  placeholder="Paste the Cookie value here" style={{ fontFamily: 'monospace', fontSize: 12 }} />
                <div style={{ color: '#6c757d', fontSize: 12, marginTop: 6, lineHeight: 1.5 }}>
                  1. Sign in to the supplier site in Chrome. 2. Press F12 → <b>Network</b> tab → reload the page → click the first request (the page itself).
                  3. Under <b>Request Headers</b> copy the whole value of <b>Cookie</b>. It stops working when the supplier signs you out.
                </div>
              </>
            )}
            {authMode === 'password' && (
              <>
                <div className="admin-form-row">
                  <div className="admin-form-group"><label className="admin-label">Username / email</label>
                    <input className="admin-input" value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" disabled={busy} /></div>
                  <div className="admin-form-group"><label className="admin-label">Password</label>
                    <input className="admin-input" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" disabled={busy} /></div>
                </div>
                <div className="admin-form-group"><label className="admin-label">Login page link (optional)</label>
                  <input className="admin-input" value={loginUrl} onChange={e => setLoginUrl(e.target.value)} placeholder="https://supplier.com/login" disabled={busy} /></div>
                <div style={{ color: '#6c757d', fontSize: 12 }}>Works on ordinary login forms. If it says it can't sign in, use the session cookie instead.</div>
              </>
            )}
            {authMode !== 'none' && <div style={{ color: '#6c757d', fontSize: 12, marginTop: 6 }}>Your supplier login is only used for this import. It is not saved.</div>}
          </div>

          <details style={{ marginBottom: 12, fontSize: 13 }}>
            <summary style={{ cursor: 'pointer', color: '#6c757d' }}>Advanced: help it recognise the links</summary>
            <div className="admin-form-row" style={{ marginTop: 8 }}>
              <div className="admin-form-group"><label className="admin-label">Product links contain</label>
                <input className="admin-input" value={hintProduct} onChange={e => setHintProduct(e.target.value)} placeholder="e.g. /item/" disabled={busy} /></div>
              <div className="admin-form-group"><label className="admin-label">Category links contain</label>
                <input className="admin-input" value={hintCategory} onChange={e => setHintCategory(e.target.value)} placeholder="e.g. /category/" disabled={busy} /></div>
            </div>
          </details>
        </form>

        {err && <div style={{ color: '#e53935', marginBottom: 12 }}>{err}</div>}

        {found && !results && (
          <>
            {found.type === 'product' ? (
              <div style={{ ...box, display: 'flex', gap: 12 }}>
                {found.product.images[0] && <img src={found.product.images[0]} alt="" style={{ width: 84, height: 84, objectFit: 'contain' }} />}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{found.product.name}</div>
                  <div style={{ fontSize: 13, color: '#6c757d' }}>
                    {found.product.price !== null ? `${found.product.price}${found.product.currency ? ' ' + found.product.currency : ''}` : 'No price found'}
                    {' · '}{found.product.images.length} image{found.product.images.length === 1 ? '' : 's'}
                    {found.product.options.length ? ` · ${found.product.options.length} options` : ''}
                    {found.product.brand ? ` · ${found.product.brand}` : ''}
                  </div>
                </div>
              </div>
            ) : (
              <div style={box}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                  <strong>{found.items.length} products in {groups.length} categor{groups.length === 1 ? 'y' : 'ies'}{found.truncated ? ' (first batch — import, then run it again for more)' : ''}</strong>
                  <span>
                    <button type="button" className="admin-btn admin-btn-secondary admin-btn-sm" onClick={() => setPicked(found.items.map(i => i.url))}>All</button>{' '}
                    <button type="button" className="admin-btn admin-btn-secondary admin-btn-sm" onClick={() => setPicked([])}>None</button>
                  </span>
                </div>
                <div style={{ maxHeight: 220, overflowY: 'auto', fontSize: 12 }}>
                  {groups.map(([name, items]) => (
                    <div key={name} style={{ marginBottom: 6 }}>
                      <label style={{ display: 'flex', gap: 6, fontWeight: 700, cursor: 'pointer' }}>
                        <input type="checkbox" checked={items.every(i => picked.includes(i.url))} onChange={() => toggleGroup(items)} />
                        {name} <span style={{ color: '#6c757d', fontWeight: 400 }}>({items.length})</span>
                      </label>
                      {items.map(i => (
                        <label key={i.url} style={{ display: 'flex', gap: 6, padding: '1px 0 1px 20px', cursor: 'pointer' }}>
                          <input type="checkbox" checked={picked.includes(i.url)} onChange={() => toggle(i.url)} />
                          <span style={{ wordBreak: 'break-all' }}>{shortUrl(i.url)}</span>
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="admin-form-row">
              <div className="admin-form-group">
                <label className="admin-label">Category in your shop</label>
                <select className="admin-select" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
                  {found.type === 'list' && <option value={SUPPLIER_CATS}>Use the supplier's categories (create them)</option>}
                  <option value="">None</option>
                  {categories.map(c => <option key={c.id} value={c.id}>{c.label || c.name}</option>)}
                </select>
              </div>
              <div className="admin-form-group">
                <label className="admin-label">Brand</label>
                <select className="admin-select" value={brandId} onChange={e => setBrandId(e.target.value)}>
                  <option value="">Use the supplier's brand</option>
                  {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
            </div>
            <div className="admin-form-row">
              <div className="admin-form-group">
                <label className="admin-label">Add to price (%)</label>
                <input className="admin-input" type="number" min="0" step="0.1" value={markupPct} onChange={e => setMarkupPct(e.target.value)} />
              </div>
              <div className="admin-form-group">
                <label className="admin-label">Stock for each</label>
                <input className="admin-input" type="number" min="0" value={stock} onChange={e => setStock(e.target.value)} />
              </div>
            </div>
            <label className="admin-form-check" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={publish} onChange={e => setPublish(e.target.checked)} /> Show in the shop right away
              <span style={{ color: '#6c757d', fontSize: 12 }}> (off = saved as inactive so you can check them first)</span>
            </label>

            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="button" className="admin-btn admin-btn-primary" onClick={runImport} disabled={busy || !picked.length}>
                {busy && progress ? `Importing ${progress.done}/${progress.total}…` : `Import ${picked.length} product${picked.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </>
        )}

        {results && (
          <>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>{okCount} of {results.length} imported</div>
            <div style={{ maxHeight: 260, overflowY: 'auto', fontSize: 13, marginBottom: 12 }}>
              {results.map((r, i) => (
                <div key={i} style={{ padding: '4px 0', borderBottom: '1px solid #f1f3f5' }}>
                  <span style={{ color: r.ok ? '#2e7d32' : '#e53935', fontWeight: 700 }}>{r.ok ? '✓' : '✗'}</span>{' '}
                  {r.name || shortUrl(r.url)}
                  {r.ok && <span style={{ color: '#6c757d' }}> — ${r.price} · {r.images} img</span>}
                  {r.error && <span style={{ color: '#e53935' }}> — {r.error}</span>}
                  {r.note && <span style={{ color: '#f57c00' }}> — {r.note}</span>}
                </div>
              ))}
            </div>
            {!publish && okCount > 0 && <div style={{ color: '#6c757d', fontSize: 12, marginBottom: 10 }}>Saved as inactive. Open each in the list, check it, and tick Active to show it.</div>}
            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-primary" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
