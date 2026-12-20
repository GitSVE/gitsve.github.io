/* Stockage local de l'app hors de Claude.
   Reproduit la petite partie de l'API utilisée par l'app (doc, collection, onSnapshot, get, orderBy)
   au-dessus de IndexedDB, avec un cache mémoire. Tout reste sur le téléphone. */
window.CARNETS_LOCAL = true;
(() => {
  const NOM_BASE = 'carnets-voyage', MAGASIN = 'docs', FICHIERS = 'fichiers';
  let mem = new Map();          // chemin -> données
  const ecouteurs = new Set();  // { col, ordre, cb }
  let pret = null, idb = null;

  function ouvrir() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(NOM_BASE, 2);
      r.onupgradeneeded = () => {
        const b = r.result;
        if (!b.objectStoreNames.contains(MAGASIN)) b.createObjectStore(MAGASIN);
        if (!b.objectStoreNames.contains(FICHIERS)) b.createObjectStore(FICHIERS);
      };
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
  function erreurTx(tx) { const e = new Error(tx.error?.message || 'Écriture annulée'); if (tx.error?.name === 'QuotaExceededError') e.code = 'quota_exceeded'; return e; }
  function persister(chemin, val, magasin = MAGASIN) {
    return new Promise((res, rej) => {
      const tx = idb.transaction(magasin, 'readwrite'), st = tx.objectStore(magasin);
      if (val === undefined) st.delete(chemin); else st.put(val, chemin);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(erreurTx(tx));
      tx.onabort = () => rej(erreurTx(tx));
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

  /* Fichiers du coffre à documents (PDF, images), gardés dans IndexedDB */
  const urls = new Map();
  const assets = {
    async upload(blob, opts) {
      await demarrer();
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      const type = opts?.type || blob.type || 'application/octet-stream';
      const b = blob.type === type ? blob : new Blob([blob], { type });
      await persister(id, b, FICHIERS);
      const url = URL.createObjectURL(b); urls.set(id, url);
      return { id, url, sizeBytes: b.size, contentType: type };
    },
    async url(id) {
      if (urls.has(id)) return urls.get(id);
      await demarrer();
      const b = await new Promise((res, rej) => { const rq = idb.transaction(FICHIERS, 'readonly').objectStore(FICHIERS).get(id); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
      if (!b) return null;
      const u = URL.createObjectURL(b); urls.set(id, u); return u;
    },
    async delete(id) {
      await demarrer();
      if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
      await persister(id, undefined, FICHIERS);
      return { deleted: true };
    }
  };

  /* Téléchargements : fichier enregistré dans « Téléchargements » du téléphone */
  const TYPES = { json: 'application/json', html: 'text/html', htm: 'text/html', gpx: 'application/gpx+xml', png: 'image/png', pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', txt: 'text/plain' };
  const downloads = {
    async save({ filename, data }) {
      const ext = (filename.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
      const type = TYPES[ext] || 'application/octet-stream';
      const url = URL.createObjectURL(data instanceof Blob ? new Blob([data], { type }) : new Blob([data], { type }));
      const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return { status: 'saved' };
    }
  };

  /* Géocodage via OpenStreetMap (Nominatim) à la place de « Trouver avec Claude ».
     Règles d'usage : https://operations.osmfoundation.org/policies/nominatim/
     (recherche sur action de l'utilisateur seulement, une à la fois, résultats gardés en cache par l'app) */
  const geo = {
    async chercher(nom, viewbox, limite = 1) {   // viewbox : zone des étapes déjà placées, pour lever les ambiguïtés
      const q = new URLSearchParams({ q: nom, format: 'jsonv2', limit: String(limite), 'accept-language': 'fr' });
      if (viewbox) q.set('viewbox', viewbox);
      const r = await fetch('https://nominatim.openstreetmap.org/search?' + q);
      if (!r.ok) { const e = new Error('Service indisponible'); e.code = r.status === 429 ? 'rate_limited' : 'error'; throw e; }
      const j = await r.json();
      const resultats = j.map(x => ({ lat: +x.lat, lon: +x.lon, lieu: x.display_name, certitude: 'moyenne' }));
      if (!resultats.length) return { lat: null, lon: null, lieu: '', certitude: 'basse', resultats };
      return { ...resultats[0], resultats };
    }
  };

  window.claude = {
    async use(nom) {
      if (nom === 'db') { await demarrer(); return db; }
      if (nom === 'downloads') return downloads;
      if (nom === 'sample') return geo;
      if (nom === 'assets') return assets;
      return null;
    }
  };
})();
