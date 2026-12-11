// ViberBox: biblioteca de instrumentos. Guarda instrumentos com nome no navegador (localStorage)
// para reusar em qualquer música. Se o instrumento usa samples, guarda também o link de cada um,
// para que ao carregar numa música sem esses samples eles possam ser adicionados.

import { Config } from "../synth/SynthConfig";
import { EditorConfig } from "./EditorConfig";
import { isLocalSampleUrl, localSampleNameOf } from "../synth/LocalSamples";

const storageKey: string = "viberboxInstrumentLibrary";

// "pitch", "noise" ou "mod": instrumento de um tipo só funciona em canal do mesmo tipo.
export type LibraryInstrumentKind = "pitch" | "noise" | "mod";

export interface LibraryInstrument {
	id: string;
	name: string;
	time: number;
	kind: LibraryInstrumentKind;
	json: any;              // o mesmo formato do Copy/Paste de instrumento
	sampleLinks: string[];  // links dos samples que o instrumento usa ("!opções!endereço")
	sampleNames: string[];  // nomes desses samples (como aparecem no menu)
}

export function getLibraryInstruments(): LibraryInstrument[] {
	try {
		const text: string | null = window.localStorage.getItem(storageKey);
		const list: any = text != null ? JSON.parse(text) : [];
		return Array.isArray(list) ? list : [];
	} catch (error) {
		return [];
	}
}

// Grava a lista inteira. Devolve false se o navegador não tiver espaço (o aviso já aparece aqui).
function setLibraryInstruments(list: LibraryInstrument[]): boolean {
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(list));
		return true;
	} catch (error) {
		window.alert("Couldn't save the instrument: this browser is out of storage space for the site.");
		return false;
	}
}

export function findLibraryInstrumentByName(name: string): LibraryInstrument | null {
	const lower: string = name.trim().toLowerCase();
	for (const item of getLibraryInstruments()) {
		if (item.name.toLowerCase() == lower) return item;
	}
	return null;
}

// Nome do sample a partir do link: "!r60!https://site/kick.wav" -> "kick.wav". Igual ao que a
// música faz ao carregar (último pedaço do endereço; para "local:" o nome do arquivo).
export function sampleNameFromLink(link: string): string {
	const url: string = link.charAt(0) == "!" && link.indexOf("!", 1) != -1 ? link.slice(link.indexOf("!", 1) + 1) : link;
	if (isLocalSampleUrl(url)) return localSampleNameOf(url);
	try {
		return decodeURIComponent(new URL(url).pathname.replace(/^([^\/]*\/)+/, ""));
	} catch (error) {
		return url;
	}
}

// A música aberta tem um sample personalizado com esse nome? (os samples não entram no
// "dicionário" de ondas, por isso a busca é na lista)
export function songHasCustomSample(name: string): boolean {
	for (let i: number = Config.firstIndexForSamplesInChipWaveList; i < Config.chipWaves.length; i++) {
		if (Config.chipWaves[i].name == name && Config.chipWaves[i].isCustomSampled) return true;
	}
	return false;
}

// Samples que o instrumento usa e o link de cada um, procurados na lista de samples da música aberta.
// Hoje só instrumentos do tipo chip tocam samples (a "onda" é o sample).
export function findSamplesUsedBy(instrumentJson: any): { links: string[], names: string[] } {
	const links: string[] = [];
	const names: string[] = [];
	const waveName: any = instrumentJson["wave"];
	if (instrumentJson["type"] != "chip" || typeof waveName != "string") return { links, names };
	if (!songHasCustomSample(waveName)) return { links, names };
	for (const link of (EditorConfig.customSamples || [])) {
		if (sampleNameFromLink(link) == waveName) {
			links.push(link);
			names.push(waveName);
			break;
		}
	}
	return { links, names };
}

// Salva (ou substitui, se "replacing" for dado) um instrumento com nome.
export function saveLibraryInstrument(name: string, kind: LibraryInstrumentKind, instrumentJson: any, replacing: LibraryInstrument | null): LibraryInstrument | null {
	const used = findSamplesUsedBy(instrumentJson);
	const item: LibraryInstrument = {
		id: replacing != null ? replacing.id : Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
		name: name,
		time: Date.now(),
		kind: kind,
		json: instrumentJson,
		sampleLinks: used.links,
		sampleNames: used.names,
	};
	const list: LibraryInstrument[] = getLibraryInstruments().filter((other) => replacing == null || other.id != replacing.id);
	list.unshift(item);
	return setLibraryInstruments(list) ? item : null;
}

// Salva um instrumento cujos samples ainda não estão na música (usado ao importar um SoundFont).
// Se já existir um com o mesmo nome, ele é substituído.
export function saveLibraryInstrumentWithSamples(name: string, kind: LibraryInstrumentKind, instrumentJson: any, sampleLinks: string[], sampleNames: string[]): boolean {
	const existing: LibraryInstrument | null = findLibraryInstrumentByName(name);
	const item: LibraryInstrument = {
		id: existing != null ? existing.id : Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
		name, time: Date.now(), kind, json: instrumentJson, sampleLinks, sampleNames,
	};
	const list: LibraryInstrument[] = getLibraryInstruments().filter((other) => existing == null || other.id != existing.id);
	list.unshift(item);
	return setLibraryInstruments(list);
}

export function renameLibraryInstrument(item: LibraryInstrument, newName: string): LibraryInstrument {
	const list: LibraryInstrument[] = getLibraryInstruments();
	for (const other of list) {
		if (other.id == item.id) other.name = newName;
	}
	setLibraryInstruments(list);
	return Object.assign({}, item, { name: newName });
}

export function deleteLibraryInstrument(item: LibraryInstrument): void {
	setLibraryInstruments(getLibraryInstruments().filter((other) => other.id != item.id));
}
