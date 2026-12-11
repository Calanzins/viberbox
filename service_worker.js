// ViberBox: service worker que deixa o editor funcionar sem internet (PWA).
//
// Duas regras:
// - Página, editor, player e bibliotecas: "internet primeiro". Com internet, sempre busca a versão
//   nova (então os updates chegam na hora) e guarda uma cópia. Sem internet, usa a cópia guardada.
// - Pacotes de samples e áudios: "guardado primeiro". São grandes e não mudam, então só são baixados
//   e guardados quando alguma música usa, e depois abrem direto da cópia.
//
// Só o essencial (uns 10 MB) é guardado na instalação; os pacotes de samples (uns 70 MB) não.

// Trocar estes nomes apaga as cópias antigas na próxima visita (só é preciso se a lista mudar).
const coreCacheName = "viberbox-core-v1";
const samplesCacheName = "viberbox-samples-v1";

// Caminhos relativos a este arquivo, para funcionar tanto em /viberbox/ quanto no servidor local.
const coreFiles = [
	"./",
	"./beepbox_editor.min.js",
	"./manifest.webmanifest",
	"./favicon.ico",
	"./icon_32.png",
	"./icon_shadow_192.png",
	"./icon_maskable_192.png",
	"./apple-touch-icon.png",
	"./player/",
	"./player/beepbox_player.min.js",
	"https://code.jquery.com/jquery-3.4.1.min.js",
	"https://cdnjs.cloudflare.com/ajax/libs/select2/4.0.7/css/select2.min.css",
	"https://cdnjs.cloudflare.com/ajax/libs/select2/4.0.7/js/select2.min.js",
	"https://fonts.googleapis.com/css?family=B612",
	"https://fonts.googleapis.com/css?family=Roboto",
];

// Arquivos que são pacotes de samples ou áudio (regra "guardado primeiro").
function isSampleRequest(url) {
	const path = url.pathname;
	return /\/(samples\d*|drumsamples|[a-z_]+_samples)\.js$/.test(path)
		|| path.indexOf("/samples/") != -1
		|| /\.(wav|mp3|ogg|flac|m4a)$/i.test(path)
		|| url.hostname == "fonts.gstatic.com"; // arquivos das fontes também não mudam
}

// Instalação: guarda o essencial. Um arquivo que falhar não impede os outros.
self.addEventListener("install", (event) => {
	event.waitUntil(
		caches.open(coreCacheName).then((cache) => Promise.all(coreFiles.map((file) => {
			const request = new Request(file, { mode: file.indexOf("http") == 0 ? "cors" : "same-origin", cache: "reload" });
			return fetch(request).then((response) => {
				if (response.ok) return cache.put(request, response);
			}).catch(() => { /* sem internet ou bloqueado: fica para a próxima visita */ });
		}))).then(() => self.skipWaiting())
	);
});

// Ativação: apaga caches de versões antigas e passa a controlar as abas já abertas.
self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches.keys().then((names) => Promise.all(names
			.filter((name) => name != coreCacheName && name != samplesCacheName)
			.map((name) => caches.delete(name))
		)).then(() => self.clients.claim())
	);
});

// Uma resposta só é guardada se veio inteira e certa (opaca = de outro site sem permissão de leitura,
// que mesmo assim pode ser usada depois, por exemplo em <script> sem integrity).
function canStore(request, response) {
	return request.method == "GET" && response && (response.ok || response.type == "opaque") && response.status != 206;
}

self.addEventListener("fetch", (event) => {
	const request = event.request;
	if (request.method != "GET") return;
	const url = new URL(request.url);
	if (url.protocol != "http:" && url.protocol != "https:") return;
	if (request.headers.has("range")) return; // pedaços de áudio: deixa o navegador cuidar

	if (isSampleRequest(url)) {
		// Guardado primeiro: usa a cópia; se não houver, baixa e guarda.
		event.respondWith(
			caches.open(samplesCacheName).then((cache) => cache.match(request).then((cached) => {
				if (cached) return cached;
				return fetch(request).then((response) => {
					if (canStore(request, response)) cache.put(request, response.clone());
					return response;
				});
			}))
		);
		return;
	}

	// Internet primeiro: busca a versão nova e atualiza a cópia; sem internet, usa a cópia.
	// O "?t=..." e afins não importam para achar a cópia (a música fica no #, que nem chega aqui).
	event.respondWith(
		fetch(request).then((response) => {
			if (canStore(request, response)) {
				const copy = response.clone();
				caches.open(coreCacheName).then((cache) => cache.put(request, copy));
			}
			return response;
		}).catch(() => caches.open(coreCacheName).then((cache) =>
			cache.match(request, { ignoreSearch: true }).then((cached) => {
				if (cached) return cached;
				// Página pedida sem internet e sem cópia exata: abre a página principal guardada.
				if (request.mode == "navigate") {
					return cache.match(url.pathname.indexOf("/player/") != -1 ? "./player/" : "./");
				}
				return caches.match(request, { ignoreSearch: true }).then((other) => other || Response.error());
			})
		))
	);
});
