// ViberBox: janela "Import SoundFont". Mostra os instrumentos de um .sf2; cada instrumento marcado
// vira UM instrumento do ViberBox. Como o ViberBox toca um sample por instrumento, quando o
// instrumento do SF2 tem vários samples (um piano com um sample por região do teclado) usa-se um
// só: o que o SF2 toca no Dó central, ou outro escolhido no menu "Sample". O primeiro instrumento
// marcado vai para o instrumento selecionado; todos ficam no menu Wave e, se a caixinha estiver
// marcada, na Instrument Library. Os samples ficam guardados neste aparelho.

import { SongDocument } from "./SongDocument";
import { SongEditor } from "./SongEditor";
import { Prompt } from "./Prompt";
import { HTML } from "imperative-html/dist/esm/elements-strict";
import { localSampleUrlFor, storeLocalSample } from "../synth/LocalSamples";
import { buildKeyMappedSound, keyMappedInstrumentJson, keyMappedSampleLink, KeyMappedSound, encodeMonoWav, midiNoteName, parseSoundFont, SoundFontFile, SoundFontPreset, SoundFontSample, soundFontInstrumentJson, soundFontSampleLink } from "./SoundFont";
import { saveLibraryInstrumentWithSamples, sampleNameFromLink } from "./InstrumentLibrary";
import { EditorConfig } from "./EditorConfig";

const { button, div, h2, p, input, label, select, option, span } = HTML;

// Um instrumento da lista: a caixinha e o menu do sample escolhido.
interface Choice { preset: SoundFontPreset; box: HTMLInputElement; sampleSelect: HTMLSelectElement; }

// Caracteres que podem atrapalhar o link do sample viram "_".
function cleanName(text: string): string {
	return text.replace(/[^\p{L}\p{N} _\-.()']/gu, "_").replace(/\s+/g, " ").trim() || "sample";
}

// O sample que o SF2 toca no Dó central (C4); se nenhum cobre o C4, o de faixa mais próxima.
function defaultSampleIndex(preset: SoundFontPreset): number {
	let best: number = 0;
	let bestDistance: number = Infinity;
	preset.samples.forEach((sample, index) => {
		const distance: number = 60 < sample.keyLow ? sample.keyLow - 60 : (60 > sample.keyHigh ? 60 - sample.keyHigh : 0);
		if (distance < bestDistance) { best = index; bestDistance = distance; }
	});
	return best;
}

function sampleLabel(sample: SoundFontSample): string {
	const keys: string = sample.keyLow <= 0 && sample.keyHigh >= 127 ? "all keys" : "keys " + (sample.keyLow == sample.keyHigh ? midiNoteName(sample.keyLow) : midiNoteName(sample.keyLow) + "–" + midiNoteName(sample.keyHigh));
	return sample.name + " (root " + midiNoteName(sample.rootKey) + ", " + keys + (sample.loops ? ", loop" : "") + ")";
}

export class SoundFontPrompt implements Prompt {
	private readonly _status: HTMLDivElement = div({ style: "margin: 4px 0; text-align: left;" }, "Reading the SoundFont...");
	private readonly _search: HTMLInputElement = input({ type: "text", placeholder: "Search instruments", style: "width: 100%; box-sizing: border-box; margin: 2px 0;" });
	private readonly _list: HTMLDivElement = div({ style: "max-height: 300px; overflow-y: auto; text-align: left; border: 1px solid var(--ui-widget-background, #444); padding: 2px; font-size: 13px;" });
	private readonly _saveToLibrary: HTMLInputElement = input({ type: "checkbox", checked: true, style: "width: auto; margin-right: 4px;" });
	private readonly _addButton: HTMLButtonElement = button({ style: "width: 100%; height: auto; min-height: var(--button-size); margin-top: 4px;", disabled: true }, "Add");
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });
	private readonly _choices: Choice[] = [];
	private readonly _pitchChannel: boolean;
	private _audioContext: AudioContext | null = null;
	private _playing: AudioBufferSourceNode | null = null;

	public readonly container: HTMLDivElement;

	constructor(private _doc: SongDocument, private _editor: SongEditor, file: File) {
		this._pitchChannel = !this._doc.song.getChannelIsNoise(this._doc.channel) && !this._doc.song.getChannelIsMod(this._doc.channel);
		this.container = div({ class: "prompt noSelection", style: "width: 340px;" },
			h2("Import SoundFont"),
			div({ style: "text-align: left; font-size: 0.9em; opacity: 0.85;" }, file.name),
			this._status,
			this._search,
			this._list,
			label({ style: "display: flex; align-items: center; margin: 6px 0 4px; text-align: left; cursor: pointer;" }, this._saveToLibrary, "Also save them to the Instrument Library"),
			p({ style: "text-align: left; font-size: 0.85em; opacity: 0.8; margin: 0.3em 0;" },
				(this._pitchChannel ? "The first instrument you check replaces the selected instrument; all of them show up in the Wave menu of chip instruments. " : "Select a pitch channel to also put the first one in it; all of them show up in the Wave menu of chip instruments. ")
				+ "When a SoundFont instrument has several samples (one per key or key range), \"All samples, switching by key\" keeps them all in one instrument; you can also pick just one. The volume envelope comes along; filters don't. The samples are stored in this browser."),
			this._addButton,
			this._cancelButton,
		);
		this._cancelButton.addEventListener("click", this._close);
		this._addButton.addEventListener("click", this._add);
		this._search.addEventListener("input", this._filter);
		this._search.addEventListener("keydown", (event: KeyboardEvent) => { if (event.key != "Escape") event.stopPropagation(); });
		file.arrayBuffer().then((buffer) => this._show(parseSoundFont(buffer))).catch((error) => {
			this._status.textContent = "Couldn't read this file: " + (error instanceof Error ? error.message : error);
		});
	}

	private _show(font: SoundFontFile): void {
		this._status.textContent = font.presets.length + " instrument" + (font.presets.length == 1 ? "" : "s") + ". Check the ones you want:";
		for (const preset of font.presets) {
			const box: HTMLInputElement = input({ type: "checkbox", style: "width: auto; margin-right: 4px;" });
			const sampleSelect: HTMLSelectElement = select({ style: "width: 100%; font-size: 12px;" });
			// Primeiro, um "mapa de teclas" por camada com vários samples (o SF2 troca de sample conforme
			// a tecla; aqui tudo vira um áudio só que faz o mesmo). Depois, cada sample sozinho.
			const defaultIndex: number = defaultSampleIndex(preset);
			const layers: string[] = [];
			for (const sample of preset.samples) if (layers.indexOf(sample.layer) == -1) layers.push(sample.layer);
			for (const layer of layers) {
				const count: number = preset.samples.filter((sample) => sample.layer == layer).length;
				if (count < 2) continue;
				sampleSelect.appendChild(option({ value: "map:" + layer }, "All " + count + " samples, switching by key" + (layers.length > 1 ? " (" + layer + ")" : "")));
			}
			preset.samples.forEach((sample, index) => sampleSelect.appendChild(option({ value: String(index) }, sampleLabel(sample))));
			// Padrão: o mapa da camada com mais samples (mais gravações = soa mais fiel no teclado todo).
			// No empate, a camada do sample do Dó central. Sem mapa, o sample do Dó central.
			const layerCount = (layer: string): number => preset.samples.filter((sample) => sample.layer == layer).length;
			let bestLayer: string = preset.samples[defaultIndex].layer;
			for (const layer of layers) if (layerCount(layer) > layerCount(bestLayer)) bestLayer = layer;
			sampleSelect.value = layerCount(bestLayer) >= 2 ? "map:" + bestLayer : String(defaultIndex);
			const play: HTMLButtonElement = button({ style: "width: auto; height: auto; padding: 0 6px; margin-left: 4px;", title: "Preview (the sample at middle C)" }, "▶");
			play.addEventListener("click", () => this._preview(this._previewSample(preset, sampleSelect)));
			box.addEventListener("change", this._updateAddButton);
			this._choices.push({ preset, box, sampleSelect });
			const row: HTMLDivElement = div({ style: "margin: 3px 0; padding-bottom: 3px; border-bottom: 1px solid var(--ui-widget-background, #444);" },
				div({ style: "display: flex; align-items: center;" },
					label({ style: "flex: 1; display: flex; align-items: center; cursor: pointer; min-width: 0;" }, box,
						span({ style: "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" }, preset.name, span({ style: "opacity: 0.65; font-size: 0.85em;" }, " (" + preset.bank + ":" + preset.program + ")"))),
					play),
				// Com um sample só não há o que escolher: mostra só a descrição dele.
				preset.samples.length > 1
					? div({ style: "display: flex; align-items: center; margin-left: 20px;" }, span({ style: "opacity: 0.75; margin-right: 4px;" }, "Sample:"), div({ class: "selectContainer", style: "flex: 1; min-width: 0;" }, sampleSelect))
					: div({ style: "margin-left: 20px; opacity: 0.65; font-size: 0.85em;" }, sampleLabel(preset.samples[0])),
			);
			row.dataset.search = preset.name.toLowerCase();
			this._list.appendChild(row);
		}
	}

	// O sample tocado pelo ▶: o escolhido, ou, no mapa de teclas, o do Dó central daquela camada.
	private _previewSample(preset: SoundFontPreset, sampleSelect: HTMLSelectElement): SoundFontSample {
		if (sampleSelect.value.indexOf("map:") == 0) {
			const layer: string = sampleSelect.value.slice(4);
			const layerPreset: SoundFontPreset = Object.assign({}, preset, { samples: preset.samples.filter((sample) => sample.layer == layer) });
			return layerPreset.samples[defaultSampleIndex(layerPreset)];
		}
		return preset.samples[parseInt(sampleSelect.value)];
	}

	private _filter = (): void => {
		const text: string = this._search.value.trim().toLowerCase();
		for (const child of Array.from(this._list.children) as HTMLElement[]) {
			child.style.display = text == "" || (child.dataset.search || "").indexOf(text) != -1 ? "" : "none";
		}
	}

	private _selected(): Choice[] {
		return this._choices.filter((c) => c.box.checked);
	}

	private _updateAddButton = (): void => {
		const count: number = this._selected().length;
		this._addButton.disabled = count == 0;
		this._addButton.textContent = count == 0 ? "Add" : "Add " + count + " instrument" + (count == 1 ? "" : "s");
	}

	private _preview(sample: SoundFontSample): void {
		if (this._audioContext == null) this._audioContext = new AudioContext();
		const context: AudioContext = this._audioContext;
		if (this._playing != null) { try { this._playing.stop(); } catch (error) { } }
		const data: Float32Array = sample.read();
		const buffer: AudioBuffer = context.createBuffer(1, Math.max(1, data.length), sample.sampleRate);
		buffer.getChannelData(0).set(data);
		const source: AudioBufferSourceNode = context.createBufferSource();
		source.buffer = buffer;
		if (sample.loops) {
			source.loop = true;
			source.loopStart = sample.loopStart / sample.sampleRate;
			source.loopEnd = sample.loopEnd / sample.sampleRate;
		}
		const gain: GainNode = context.createGain();
		gain.gain.value = 0.6;
		source.connect(gain).connect(context.destination);
		source.start();
		if (sample.loops) source.stop(context.currentTime + Math.max(1.5, data.length / sample.sampleRate));
		this._playing = source;
	}

	private _add = async (): Promise<void> => {
		const chosen: Choice[] = this._selected();
		if (chosen.length == 0) return;
		this._addButton.disabled = true;
		this._addButton.textContent = "Saving samples...";
		try {
			// Samples que a música já tem: nome -> endereço (para não repetir nome com áudio diferente).
			const existing: Map<string, string> = new Map();
			for (const link of (EditorConfig.customSamples || [])) existing.set(sampleNameFromLink(link), link.slice(link.lastIndexOf("!") + 1));
			const taken: Set<string> = new Set();
			const links: string[] = [];
			const names: string[] = [];
			let firstJson: any = null;
			for (const { preset, sampleSelect } of chosen) {
				// Mapa de teclas (vários samples num áudio só) ou um sample sozinho.
				const mapLayer: string | null = sampleSelect.value.indexOf("map:") == 0 ? sampleSelect.value.slice(4) : null;
				const sample: SoundFontSample = this._previewSample(preset, sampleSelect);
				const mapped: KeyMappedSound | null = mapLayer != null ? buildKeyMappedSound(preset.samples.filter((s) => s.layer == mapLayer), sample) : null;
				const wav: ArrayBuffer = mapped != null ? encodeMonoWav(mapped.data, mapped.sampleRate) : encodeMonoWav(sample.read(), sample.sampleRate);
				// O nome é o do instrumento do SF2. O mesmo nome só é reaproveitado se for o mesmo áudio.
				const base: string = cleanName(preset.name);
				let candidate: string = base;
				for (let n: number = 2; taken.has(candidate) || (existing.has(candidate + ".wav") && existing.get(candidate + ".wav") != localSampleUrlFor(candidate + ".wav", wav.byteLength)); n++) {
					candidate = base + " " + n;
				}
				taken.add(candidate);
				const fileName: string = candidate + ".wav";
				const url: string = await storeLocalSample(fileName, wav);
				const link: string = mapped != null ? keyMappedSampleLink(url, mapped) : soundFontSampleLink(url, sample);
				const json: any = mapped != null ? keyMappedInstrumentJson(fileName, mapped, this._doc.song.tempo) : soundFontInstrumentJson(fileName, sample, this._doc.song.tempo);
				links.push(link);
				names.push(fileName);
				if (firstJson == null) firstJson = json;
				if (this._saveToLibrary.checked) saveLibraryInstrumentWithSamples(candidate, "pitch", json, [link], [fileName]);
			}
			this._stopPreview();
			// Só o primeiro vai para o instrumento selecionado (e só se o canal for pitch).
			this._editor.addSamplesAndApplyAfterReload(links, this._pitchChannel ? { sampleNames: names, instrumentJson: firstJson } : { sampleNames: [] });
		} catch (error) {
			window.alert("Couldn't save the samples in this browser:\n" + error);
			this._updateAddButton();
		}
	}

	private _stopPreview(): void {
		if (this._playing != null) { try { this._playing.stop(); } catch (error) { } this._playing = null; }
		if (this._audioContext != null) { this._audioContext.close(); this._audioContext = null; }
	}

	private _close = (): void => {
		this._doc.undo();
	}

	public cleanUp = (): void => {
		this._stopPreview();
		this._cancelButton.removeEventListener("click", this._close);
		this._addButton.removeEventListener("click", this._add);
	}
}
