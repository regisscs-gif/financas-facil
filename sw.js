var CACHE = 'ff-v139';
// Arquivos do core/ (regras) — mesma lista de CORE_ARQS no index.html (um teste confere).
var CORE = ['index', 'datas', 'ciclo', 'fixos', 'cartoes', 'parcelas', 'resumos', 'categorias', 'importacao', 'migracoes', 'comandos'];
var VER = CACHE.replace('ff-', '');
var SHELL = ['/financas-facil/', '/financas-facil/index.html'].concat(
  CORE.map(function(a) { return '/financas-facil/core/' + a + '.js?v=' + VER; })
);

self.addEventListener('install', function(e) {
  e.waitUntil(
    caches.open(CACHE).then(function(c) { return c.addAll(SHELL); })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE; }).map(function(k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function(e) {
  var url = e.request.url;
  // Deixa passar requisições externas (Supabase, CDNs)
  if (!url.startsWith(self.location.origin)) return;
  var ehCore = url.indexOf('/financas-facil/core/') >= 0;
  e.respondWith(
    fetch(e.request).then(function(response) {
      // Atualiza cache do shell (e do core) sempre que online
      if (url.includes('/financas-facil/index.html') || url.endsWith('/financas-facil/') || (ehCore && response.ok)) {
        var clone = response.clone();
        caches.open(CACHE).then(function(c) { c.put(e.request, clone); });
      }
      return response;
    }).catch(function() {
      // Offline: serve do cache (core: a versão pedida; senão qualquer cópia do mesmo arquivo)
      return caches.match(e.request).then(function(cached) {
        if (cached) return cached;
        if (ehCore) return caches.match(e.request, { ignoreSearch: true });
        return caches.match('/financas-facil/index.html');
      });
    })
  );
});
