// ViberBox: samples carregados do próprio aparelho (como o Audio File Processor do LMMS).
// O link da música só guarda texto, então o áudio fica guardado no navegador (IndexedDB) e a
// música aponta para ele com um endereço "local:<tamanho em bytes>/<nome do arquivo>".
// Quem tiver o mesmo arquivo (mesmo nome e tamanho) e carregá-lo cai na mesma chave, então a
// música passa a tocar também no aparelho dessa pessoa.

const databaseName: string = "viberboxLocalSamples";
const storeName: string = "files";
export const localSamplePrefix: string = "local:";

export function isLocalSampleUrl(url: string): boolean {
	return url.slice(0, localSamplePrefix.length) === localSamplePrefix;
}

// "local:1234/kick%20drum.wav" -> chave "1234/kick drum.wav".
export function localSampleKeyOf(url: string): string {
	return decodeURIComponent(url.slice(localSamplePrefix.length));
}

// Nome que aparece para a pessoa, ex.: "kick drum.wav".
export function localSampleNameOf(url: string): string {
	const key: string = localSampleKeyOf(url);
	return key.slice(key.indexOf("/") + 1);
}

export function localSampleUrlFor(fileName: string, byteLength: number): string {
	return localSamplePrefix + byteLength + "/" + encodeURIComponent(fileName);
}

function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request: IDBOpenDBRequest = indexedDB.open(databaseName, 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(storeName);
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

// Guarda os bytes do arquivo e devolve o endereço "local:..." para usar na lista de samples.
export async function storeLocalSample(fileName: string, data: ArrayBuffer): Promise<string> {
	const url: string = localSampleUrlFor(fileName, data.byteLength);
	const database: IDBDatabase = await openDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction: IDBTransaction = database.transaction(storeName, "readwrite");
		transaction.objectStore(storeName).put(data, localSampleKeyOf(url));
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
	return url;
}

// Guarda os bytes exatamente no endereço dado (usado ao importar o .zip de uma música).
export async function storeLocalSampleForUrl(url: string, data: ArrayBuffer): Promise<void> {
	const database: IDBDatabase = await openDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction: IDBTransaction = database.transaction(storeName, "readwrite");
		transaction.objectStore(storeName).put(data, localSampleKeyOf(url));
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
}

// Endereços de todos os arquivos guardados. O tamanho de cada um já está no próprio endereço.
export async function listLocalSampleUrls(): Promise<string[]> {
	const database: IDBDatabase = await openDatabase();
	const keys: IDBValidKey[] = await new Promise<IDBValidKey[]>((resolve, reject) => {
		const request: IDBRequest = database.transaction(storeName, "readonly").objectStore(storeName).getAllKeys();
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	database.close();
	return keys.map((key: IDBValidKey) => {
		const text: string = String(key);
		return localSamplePrefix + text.slice(0, text.indexOf("/") + 1) + encodeURIComponent(text.slice(text.indexOf("/") + 1));
	});
}

export function localSampleSizeOf(url: string): number {
	return parseInt(localSampleKeyOf(url)) || 0;
}

export async function deleteLocalSamples(urls: string[]): Promise<void> {
	const database: IDBDatabase = await openDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction: IDBTransaction = database.transaction(storeName, "readwrite");
		for (const url of urls) transaction.objectStore(storeName).delete(localSampleKeyOf(url));
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
}

// Lê os bytes guardados. Devolve null se o arquivo não está neste aparelho.
export async function loadLocalSample(url: string): Promise<ArrayBuffer | null> {
	const database: IDBDatabase = await openDatabase();
	const result: ArrayBuffer | null = await new Promise<ArrayBuffer | null>((resolve, reject) => {
		const request: IDBRequest = database.transaction(storeName, "readonly").objectStore(storeName).get(localSampleKeyOf(url));
		request.onsuccess = () => resolve(request.result != undefined ? request.result as ArrayBuffer : null);
		request.onerror = () => reject(request.error);
	});
	database.close();
	return result;
}

// Erro com mensagem clara para quando a música usa um arquivo que não está neste aparelho.
export class MissingLocalSampleError extends Error {
	constructor(public readonly fileName: string) {
		super("This song uses \"" + fileName + "\", a file loaded on another device. Load the same file in Edit > Add Custom Samples > \"Load audio file from this device\" to hear it.");
		this.name = "MissingLocalSampleError";
	}
}
