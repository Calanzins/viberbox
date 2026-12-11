// ViberBox: monta um arquivo .zip simples, sem compressão ("store"), para baixar vários
// arquivos de uma vez (ex.: os stems). .wav quase não diminui comprimido, então não vale a pena
// trazer uma biblioteca de compressão só para isso.

export interface ZipEntry {
	name: string;
	data: Uint8Array;
}

// Tabela do CRC32 (a "soma de verificação" que o formato zip exige para cada arquivo).
let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
	if (crcTable != null) return crcTable;
	crcTable = new Uint32Array(256);
	for (let n: number = 0; n < 256; n++) {
		let c: number = n;
		for (let k: number = 0; k < 8; k++) {
			c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
		}
		crcTable[n] = c >>> 0;
	}
	return crcTable;
}

function crc32(data: Uint8Array): number {
	const table: Uint32Array = getCrcTable();
	let crc: number = 0xFFFFFFFF;
	for (let i: number = 0; i < data.length; i++) {
		crc = table[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Data e hora no formato antigo do DOS, que o zip usa.
function dosDateTime(date: Date): [number, number] {
	const time: number = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
	const day: number = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
	return [time, day];
}

export function makeZip(entries: ZipEntry[]): Blob {
	const encoder: TextEncoder = new TextEncoder();
	const [time, day] = dosDateTime(new Date());
	const parts: BlobPart[] = [];
	const central: Uint8Array[] = [];
	let offset: number = 0;

	for (const entry of entries) {
		const nameBytes: Uint8Array = encoder.encode(entry.name);
		const crc: number = crc32(entry.data);
		const size: number = entry.data.length;

		// Cabeçalho local, logo antes dos bytes do arquivo.
		const local: DataView = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034B50, true);
		local.setUint16(4, 20, true);         // versão necessária
		local.setUint16(6, 0x0800, true);     // nomes em UTF-8 (acentos funcionam)
		local.setUint16(8, 0, true);          // sem compressão
		local.setUint16(10, time, true);
		local.setUint16(12, day, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, size, true);
		local.setUint32(22, size, true);
		local.setUint16(26, nameBytes.length, true);
		local.setUint16(28, 0, true);
		parts.push(local.buffer, nameBytes, entry.data);

		// Entrada do "índice" no fim do zip, apontando para o cabeçalho local.
		const header: DataView = new DataView(new ArrayBuffer(46));
		header.setUint32(0, 0x02014B50, true);
		header.setUint16(4, 20, true);
		header.setUint16(6, 20, true);
		header.setUint16(8, 0x0800, true);
		header.setUint16(10, 0, true);
		header.setUint16(12, time, true);
		header.setUint16(14, day, true);
		header.setUint32(16, crc, true);
		header.setUint32(20, size, true);
		header.setUint32(24, size, true);
		header.setUint16(28, nameBytes.length, true);
		header.setUint32(42, offset, true);
		const headerBytes: Uint8Array = new Uint8Array(46 + nameBytes.length);
		headerBytes.set(new Uint8Array(header.buffer), 0);
		headerBytes.set(nameBytes, 46);
		central.push(headerBytes);

		offset += 30 + nameBytes.length + size;
	}

	let centralSize: number = 0;
	for (const headerBytes of central) {
		parts.push(headerBytes);
		centralSize += headerBytes.length;
	}

	// Fim do índice: quantos arquivos e onde o índice começa.
	const end: DataView = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054B50, true);
	end.setUint16(8, entries.length, true);
	end.setUint16(10, entries.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	parts.push(end.buffer);

	return new Blob(parts, { type: "application/zip" });
}

// ViberBox: lê um .zip e devolve os arquivos dele. Aceita arquivos sem compressão (como os que o
// ViberBox gera) e comprimidos com "deflate" (se a pessoa descompactar e compactar de novo no
// Windows, por exemplo), usando o descompactador que já vem no navegador.
export async function readZip(buffer: ArrayBuffer): Promise<ZipEntry[]> {
	const bytes: Uint8Array = new Uint8Array(buffer);
	const view: DataView = new DataView(buffer);

	// O "fim do índice" fica nos últimos bytes (pode ter um comentário depois, por isso a busca).
	let endOffset: number = -1;
	for (let i: number = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
		if (view.getUint32(i, true) == 0x06054B50) { endOffset = i; break; }
	}
	if (endOffset == -1) throw new Error("This is not a valid .zip file.");

	const entryCount: number = view.getUint16(endOffset + 10, true);
	let offset: number = view.getUint32(endOffset + 16, true);
	const decoder: TextDecoder = new TextDecoder();
	const entries: ZipEntry[] = [];

	for (let i: number = 0; i < entryCount; i++) {
		if (view.getUint32(offset, true) != 0x02014B50) throw new Error("This .zip file is damaged.");
		const method: number = view.getUint16(offset + 10, true);
		const compressedSize: number = view.getUint32(offset + 20, true);
		const nameLength: number = view.getUint16(offset + 28, true);
		const extraLength: number = view.getUint16(offset + 30, true);
		const commentLength: number = view.getUint16(offset + 32, true);
		const localOffset: number = view.getUint32(offset + 42, true);
		const name: string = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
		offset += 46 + nameLength + extraLength + commentLength;

		if (name.charAt(name.length - 1) == "/") continue; // pasta, não arquivo

		// O cabeçalho local tem seu próprio tamanho de nome/extra; os dados vêm logo depois.
		const localNameLength: number = view.getUint16(localOffset + 26, true);
		const localExtraLength: number = view.getUint16(localOffset + 28, true);
		const dataStart: number = localOffset + 30 + localNameLength + localExtraLength;
		const raw: Uint8Array = bytes.slice(dataStart, dataStart + compressedSize);

		if (method == 0) {
			entries.push({ name: name, data: raw });
		} else if (method == 8) {
			const DecompressionStreamClass: any = (<any>window)["DecompressionStream"];
			if (DecompressionStreamClass == undefined) throw new Error("This browser can't open compressed .zip files. Try a newer browser.");
			const stream: ReadableStream = new Blob([raw]).stream().pipeThrough(new DecompressionStreamClass("deflate-raw"));
			entries.push({ name: name, data: new Uint8Array(await new Response(stream).arrayBuffer()) });
		} else {
			throw new Error("\"" + name + "\" uses a .zip compression this site can't open.");
		}
	}
	return entries;
}
