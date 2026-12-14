// ViberBox: ajuda para o painel do modulador (canal de modulação).
//
// O editor guarda e lê cada opção da lista "Setting" pelo nome interno ("pan", "+ chorus", ...), que
// é o mesmo nome usado em Config.modulators. Aqui esse nome fica guardado em data-mod-name, e o texto
// visível passa a ser um nome mais claro, organizado em grupos. Nada disso muda o formato das músicas.

import { Config } from "../synth/SynthConfig";
import { HTML } from "imperative-html/dist/esm/elements-strict";

const { option, optgroup } = HTML;

// Nomes mais claros para a lista. O que não estiver aqui aparece com a primeira letra maiúscula.
const friendlyNames: { [name: string]: string } = {
	"none": "(nothing)",
	"song volume": "Song volume",
	"tempo": "Tempo (BPM)",
	"song reverb": "Song reverb",
	"next bar": "Jump to next bar",
	"song detune": "Song detune (fine pitch)",
	"song eq": "Song EQ filter",
	"note volume": "Note volume",
	"mix volume": "Mix volume (fader)",
	"pan": "Panning (left / right)",
	"pan delay": "Panning delay",
	"reverb": "Reverb amount",
	"distortion": "Distortion amount",
	"bit crush": "Bit crush",
	"freq crush": "Frequency crush",
	"chorus": "Chorus amount",
	"echo": "Echo sustain",
	"echo delay": "Echo delay time",
	"ring modulation": "Ring modulation",
	"ring mod hertz": "Ring mod speed (Hz)",
	"granular": "Granular amount",
	"grain freq": "Grain frequency",
	"grain size": "Grain size",
	"grain range": "Grain range",
	"phaser": "Phaser amount",
	"phaser frequency": "Phaser frequency",
	"phaser feedback": "Phaser feedback",
	"phaser stages": "Phaser stages",
	"pitch shift": "Pitch shift",
	"detune": "Detune (fine pitch)",
	"vibrato depth": "Vibrato depth",
	"vibrato speed": "Vibrato speed",
	"vibrato delay": "Vibrato delay",
	"arp speed": "Arpeggio speed",
	"reset arp": "Restart arpeggio",
	"eq filter": "EQ filter",
	"eq filt cut": "EQ filter cutoff",
	"eq filt peak": "EQ filter peak",
	"note filter": "Note filter",
	"note filt cut": "Note filter cutoff",
	"note filt peak": "Note filter peak",
	"fm feedback": "FM feedback",
	"vowel": "Vowel (sung vowel)",
	"compressor threshold": "Compressor threshold",
	"compressor ratio": "Compressor ratio",
	"sidechain duck": "Sidechain duck",
	"fm slider 1": "FM operator 1 volume",
	"fm slider 2": "FM operator 2 volume",
	"fm slider 3": "FM operator 3 volume",
	"fm slider 4": "FM operator 4 volume",
	"fm slider 5": "FM operator 5 volume",
	"fm slider 6": "FM operator 6 volume",
	"pulse width": "Pulse width",
	"decimal offset": "Pulse width (fine)",
	"dynamism": "Supersaw dynamism",
	"spread": "Supersaw spread",
	"saw shape": "Supersaw shape",
	"sustain": "String sustain",
	"invert wave": "Invert wave",
	"envelope speed": "Envelope speed (all)",
	"individual envelope speed": "Envelope speed (one)",
	"individual envelope lower bound": "Envelope lower limit",
	"individual envelope upper bound": "Envelope upper limit",
	"reset envelope": "Restart envelope",
};

// Grupos da lista, na ordem em que aparecem.
const groupOrder: string[] = ["Whole song", "Volume & panning", "Pitch & vibrato", "Sound shape", "Filters", "Effects", "Envelopes", "Add an effect to the instrument"];

function groupOf(name: string): string {
	if (name.indexOf("+ ") == 0) return "Add an effect to the instrument";
	if (["song volume", "tempo", "song reverb", "next bar", "song detune", "song eq"].indexOf(name) != -1) return "Whole song";
	if (["note volume", "mix volume", "pan", "pan delay"].indexOf(name) != -1) return "Volume & panning";
	if (["pitch shift", "detune", "vibrato depth", "vibrato speed", "vibrato delay", "arp speed", "reset arp"].indexOf(name) != -1) return "Pitch & vibrato";
	if (name.indexOf("eq filt") == 0 || name.indexOf("note filt") == 0) return "Filters";
	if (name.indexOf("envelope") != -1) return "Envelopes";
	if (name.indexOf("fm ") == 0 || ["pulse width", "decimal offset", "dynamism", "spread", "saw shape", "sustain", "invert wave", "vowel"].indexOf(name) != -1) return "Sound shape";
	return "Effects";
}

// Nome mostrado para uma opção. As do grupo "add an effect" mostram o nome do efeito.
export function friendlyModSettingName(name: string): string {
	const baseName: string = name.indexOf("+ ") == 0 ? name.substring(2) : name;
	const friendly: string = friendlyNames[baseName] != undefined ? friendlyNames[baseName] : baseName.charAt(0).toUpperCase() + baseName.substring(1);
	return name.indexOf("+ ") == 0 ? "Add " + friendly.charAt(0).toLowerCase() + friendly.substring(1) : friendly;
}

// Monta a lista "Setting": "(nothing)" no topo e o resto em grupos. Cada opção guarda o nome interno.
export function fillModSettingMenu(menu: HTMLSelectElement, settingList: string[], unusedSettingList: string[]): void {
	const groups: { [group: string]: HTMLOptGroupElement } = {};
	const makeOption = (name: string): HTMLOptionElement => {
		const item: HTMLOptionElement = option({ value: name }, friendlyModSettingName(name));
		item.dataset.modName = name;
		return item;
	};
	for (const name of settingList.concat(unusedSettingList)) {
		if (name == "none") {
			menu.appendChild(makeOption(name));
			continue;
		}
		const group: string = groupOf(name);
		if (groups[group] == undefined) groups[group] = optgroup({ label: group });
		groups[group].appendChild(makeOption(name));
	}
	for (const group of groupOrder) {
		if (groups[group] != undefined) menu.appendChild(groups[group]);
	}
}

// Posição (em menu.options) da opção com esse nome interno, ou -1.
export function findModSettingOption(menu: HTMLSelectElement, name: string): number {
	for (let i: number = 0; i < menu.options.length; i++) {
		if (modSettingNameOf(menu.options[i]) == name) return i;
	}
	return -1;
}

// Nome interno de uma opção (as opções antigas, sem data-mod-name, usam o texto).
export function modSettingNameOf(item: HTMLOptionElement): string {
	return item.dataset.modName != undefined ? item.dataset.modName : (item.textContent as string);
}

// Troca $LO/$MID/$HI pelos números reais, como a janela de ajuda (TipPrompt) faz.
function fillRange(text: string, modulatorIndex: number): string {
	const modulator = Config.modulators[modulatorIndex];
	return text
		.replace("$LO", "" + modulator.convertRealFactor)
		.replace("$MID", "" + (modulator.convertRealFactor + modulator.maxRawVol / 2))
		.replace("$HI", "" + (modulator.convertRealFactor + modulator.maxRawVol));
}

// Explicação curta que fica sempre visível embaixo do "Setting": a primeira frase da ajuda
// e a faixa de valores (ex.: "0 – 100"). Vazio para "nothing".
export function shortModSettingHelp(modulatorIndex: number): string {
	const modulator = Config.modulators[modulatorIndex];
	if (modulator == undefined || modulator.name == "none") return "";
	const description: string = modulator.promptDesc.length > 0 ? fillRange(modulator.promptDesc[0], modulatorIndex) : "";
	const range: string = modulatorRangeText(modulatorIndex);
	return description + (range != "" ? " Range: " + range + "." : "");
}

// Faixa de valores de um modulador, tirada da última linha da ajuda ("[0 - 100] [L-R]").
export function modulatorRangeText(modulatorIndex: number): string {
	const modulator = Config.modulators[modulatorIndex];
	if (modulator == undefined || modulator.promptDesc.length == 0) return "";
	const last: string = fillRange(modulator.promptDesc[modulator.promptDesc.length - 1], modulatorIndex);
	const match: RegExpMatchArray | null = last.match(/\[(-?[\d.]+\s*-\s*-?[\d.]+)\]/);
	return match != null ? match[1].replace(/\s*-\s*(?=-?[\d.]+$)/, " – ") : "";
}
