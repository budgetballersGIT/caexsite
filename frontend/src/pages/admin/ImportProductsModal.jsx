import React, { useEffect, useState } from 'react';
import { adminFetch } from './utils/api';

const CHUNK = 8; // keep in step with MAX_PER_CALL on the server

const shortUrl = u => { try { const x = new URL(u); return x.hostname + x.pathname; } catch { return u; } };

// Paste a link from a partner/supplier site → preview → import (images are copied to your Cloudinary).
export default function ImportProductsModal({ onClose, onDone }) {
  const [url, setUrl]             = useState('');
  const [busy, setBusy]           = useState(false);
  const [err, setErr]             = useState(null);
  const [found, setFound]         = useState(null);   // { type: 'product'|'list', product?, urls? }
  const [picked, setPicked]       = useState([]);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands]       = useState([]);
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId]     = useState('');
  const [markupPct, setMarkupPct] = useState('0');
  const [stock, setStock]         = useState('10');
  const [publish, setPublish]     = useState(false);
  const [progress, setProgress]   = useState(null);   // { done, total }
  const [results, setResults]     = useState(null);

  useEffect(() => {
    Promise.all([adminFetch('/admin/categories?limit=200'), adminFetch('/admin/brands?limit=200')])
      .then(([c, b]) => { setCategories(c.categories || c || []); setBrands(b.brands || b || []); })
      .catch(() => {});
  }, []);

  const lookup = async e => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true); setErr(null); setFound(null); setResults(null);
    try {
      const d = await adminFetch('/admin/import/preview', { method: 'POST', body: { url: url.trim() } });
      setFound(d);
      setPicked(d.type === 'list' ? d.urls : [d.product.url]);
    } catch (e2) { setErr(e2.message); }
    finally { setBusy(false); }
  };

  const toggle = u => setPicked(p => (p.includes(u) ? p.filter(x => x !== u) : [...p, u]));

  const runImport = async () => {
    if (!picked.length) return;
    setBusy(true); setErr(null); setResults(null);
    const all = [];
    setProgress({ done: 0, total: picked.length });
    try {
      for (let i = 0; i < picked.length; i += CHUNK) {
        const urls = picked.slice(i, i + CHUNK);
        const d = await adminFetch('/admin/import/run', {
          method: 'POST',
          body: { urls, categoryId, brandId, markupPct, stock, publish },
        });
        all.push(...d.results);
        setProgress({ done: Math.min(i + CHUNK, picked.length), total: picked.length });
      }
    } catch (e2) { setErr(e2.message); }
    setResults(all);
    setProgress(null);
    setBusy(false);
    if (all.some(r => r.ok)) onDone && onDone();
  };

  const okCount = results ? results.filter(r => r.ok).length : 0;

  return (
    <div className="admin-modal-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="admin-modal" style={{ maxWidth: 640, width: '94%', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="admin-modal-title">Import products from a link</div>
        <div style={{ color: '#6c757d', fontSize: 12, marginBottom: 12 }}>
          Paste a product page or a category page from a partner or supplier site you have permission to reuse.
          Images are copied to your own image storage.
        </div>

        <form onSubmit={lookup} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <input className="admin-input" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://supplier.com/products/…" disabled={busy} />
          <button type="submit" className="admin-btn admin-btn-primary" disabled={busy || !url.trim()}>{busy && !found ? 'Reading…' : 'Find'}</button>
        </form>

        {err && <div style={{ color: '#e53935', marginBottom: 12 }}>{err}</div>}

        {found && !results && (
          <>
            {found.type === 'product' ? (
              <div style={{ display: 'flex', gap: 12, border: '1px solid #dee2e6', borderRadius: 8, padding: 10, marginBottom: 12 }}>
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
              <div style={{ border: '1px solid #dee2e6', borderRadius: 8, padding: 10, marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                  <strong>{found.urls.length} products found</strong>
                  <span>
                    <button type="button" className="admin-btn admin-btn-secondary admin-btn-sm" onClick={() => setPicked(found.urls)}>All</button>{' '}
                    <button type="button" className="admin-btn admin-btn-secondary admin-btn-sm" onClick={() => setPicked([])}>None</button>
                  </span>
                </div>
                <div style={{ maxHeight: 180, overflowY: 'auto', fontSize: 12 }}>
                  {found.urls.map(u => (
                    <label key={u} style={{ display: 'flex', gap: 6, padding: '2px 0', cursor: 'pointer' }}>
                      <input type="checkbox" checked={picked.includes(u)} onChange={() => toggle(u)} /> <span style={{ wordBreak: 'break-all' }}>{shortUrl(u)}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="admin-form-row">
              <div className="admin-form-group">
                <label className="admin-label">Category</label>
                <select className="admin-select" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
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
            <div style={{ maxHeight: 240, overflowY: 'auto', fontSize: 13, marginBottom: 12 }}>
              {results.map((r, i) => (
                <div key={i} style={{ padding: '4px 0', borderBottom: '1px solid #f1f3f5' }}>
                  <span style={{ color: r.ok ? '#2e7d32' : '#e53935', fontWeight: 700 }}>{r.ok ? '✓' : '✗'}</span>{' '}
                  {r.name || shortUrl(r.url)}
                  {r.ok && <span style={{ color: '#6c757d' }}> — ${r.price} · {r.images} img{r.hotlinked ? ` (${r.hotlinked} not copied)` : ''}</span>}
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
