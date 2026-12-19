/* Stockage local de l'app hors de Claude.
   Reproduit la petite partie de l'API utilisée par l'app (doc, collection, onSnapshot, get, orderBy)
   au-dessus de IndexedDB, avec un cache mémoire. Tout reste sur le téléphone. */
(() => {
  const NOM_BASE = 'carnets-voyage', MAGASIN = 'docs';
  let mem = new Map();          // chemin -> données
  const ecouteurs = new Set();  // { col, ordre, cb }
  let pret = null, idb = null;

  function ouvrir() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(NOM_BASE, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(MAGASIN);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  function demarrer() {
    if (pret) return pret;
    pret = (async () => {
      try { await navigator.storage?.persist?.(); } catch (e) {}
      idb = await ouvrir();
      await new Promise((res, rej) => {
        const tx = idb.transaction(MAGASIN, 'readonly'), st = tx.objectStore(MAGASIN);
        const rq = st.openCursor();
        rq.onsuccess = () => { const c = rq.result; if (c) { mem.set(c.key, c.value); c.continue(); } else res(); };
        rq.onerror = () => rej(rq.error);
      });
    })();
    return pret;
  }
  function persister(chemin, val) {
    return new Promise((res, rej) => {
      const tx = idb.transaction(MAGASIN, 'readwrite'), st = tx.objectStore(MAGASIN);
      if (val === undefined) st.delete(chemin); else st.put(val, chemin);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => { const e = new Error(tx.error?.message || 'Écriture annulée'); if (tx.error?.name === 'QuotaExceededError') e.code = 'quota_exceeded'; rej(e); };
    });
  }
  const clone = o => JSON.parse(JSON.stringify(o));
  function instantane(col, ordre) {
    const pre = col + '/';
    let docs = [...mem.entries()].filter(([k]) => k.startsWith(pre) && !k.slice(pre.length).includes('/'))
      .map(([k, v]) => ({ id: k.slice(pre.length), _v: v }));
    if (ordre) docs.sort((a, b) => (a._v[ordre] ?? 0) - (b._v[ordre] ?? 0));
    return { docs: docs.map(d => ({ id: d.id, data: () => clone(d._v) })), metadata: { fromCache: false }, size: docs.length };
  }
  function notifier(chemin) {
    const col = chemin.slice(0, chemin.lastIndexOf('/'));
    ecouteurs.forEach(l => { if (l.col === col) try { l.cb(instantane(l.col, l.ordre)); } catch (e) { console.error(e); } });
  }
  async function ecrire(chemin, val) {
    await demarrer();
    const avant = mem.get(chemin);
    if (val === undefined) mem.delete(chemin); else mem.set(chemin, val);
    try { await persister(chemin, val); }
    catch (e) { if (avant === undefined) mem.delete(chemin); else mem.set(chemin, avant); throw e; }
    notifier(chemin);
  }

  function collection(col, ordre) {
    return {
      orderBy: champ => collection(col, champ),
      onSnapshot(cb, err) {
        const l = { col, ordre, cb };
        ecouteurs.add(l);
        demarrer().then(() => { if (ecouteurs.has(l)) cb(instantane(col, ordre)); }, e => err?.(e));
        return () => ecouteurs.delete(l);
      },
      async get() { await demarrer(); return instantane(col, ordre); }
    };
  }
  function doc(chemin) {
    return {
      set: d => ecrire(chemin, clone(d)),
      async update(d) {
        await demarrer();
        if (!mem.has(chemin)) { const e = new Error('Élément introuvable'); e.code = 'not_found'; throw e; }
        return ecrire(chemin, { ...mem.get(chemin), ...clone(d) });
      },
      delete: () => ecrire(chemin, undefined)
    };
  }
  const db = { doc, collection: c => collection(c) };

  /* Téléchargements : fichier enregistré dans « Téléchargements » du téléphone */
  const downloads = {
    async save({ filename, data }) {
      const type = /\.json$/i.test(filename) ? 'application/json' : /\.html?$/i.test(filename) ? 'text/html' : 'application/octet-stream';
      const url = URL.createObjectURL(new Blob([data], { type }));
      const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  };

  /* Géocodage via OpenStreetMap (Nominatim) à la place de « Trouver avec Claude » */
  const geo = {
    async chercher(nom, viewbox) {   // viewbox : zone des étapes déjà placées, pour lever les ambiguïtés
      const q = new URLSearchParams({ q: nom, format: 'jsonv2', limit: '1', 'accept-language': 'fr' });
      if (viewbox) q.set('viewbox', viewbox);
      const r = await fetch('https://nominatim.openstreetmap.org/search?' + q);
      if (!r.ok) { const e = new Error('Service indisponible'); e.code = r.status === 429 ? 'rate_limited' : 'error'; throw e; }
      const j = await r.json();
      if (!j.length) return { lat: null, lon: null, lieu: '', certitude: 'basse' };
      return { lat: +j[0].lat, lon: +j[0].lon, lieu: j[0].display_name, certitude: 'moyenne' };
    }
  };

  window.claude = {
    async use(nom) {
      if (nom === 'db') { await demarrer(); return db; }
      if (nom === 'downloads') return downloads;
      if (nom === 'sample') return geo;
      return null;
    }
  };
})();
