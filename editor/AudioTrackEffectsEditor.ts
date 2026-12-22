// ViberBox (faixas de áudio): o painel de efeitos de uma faixa. Fica no lugar do "Instrument Settings"
// enquanto a aba Audio está aberta, com os mesmos sliders dos instrumentos (a lista vem de AudioTrackEffects.ts).

import { HTML } from "imperative-html/dist/esm/elements-strict";
import { Config } from "../synth/SynthConfig";
import { Instrument, Song } from "../synth/synth";
import { AudioTrack } from "../synth/AudioClips";
import { AudioEffect, AudioEffectSetting, audioEffects } from "../synth/AudioTrackEffects";
import { SongDocument } from "./SongDocument";
import { Slider } from "./HTMLWrapper";
import { FilterEditor } from "./FilterEditor";
import { ChangeAudioTracks } from "./changes";
import { ColorConfig } from "./ColorConfig";

const { div, span, input, select, option } = HTML;

export class AudioTrackEffectsEditor {
	public trackIndex: number = 0;

	private readonly _title: HTMLDivElement = div({ style: `padding: 3px 0; text-align: center; color: ${ColorConfig.secondaryText};` });
	private readonly _volumeSlider: Slider;
	private readonly _effectsSelect: HTMLSelectElement = select({ title: "Turn effects on and off for this track" });
	private readonly _eqEditor: FilterEditor;
	private readonly _rows: { effect: AudioEffect, setting: AudioEffectSetting, row: HTMLDivElement, update: (rack: Instrument) => void }[] = [];
	private readonly _controls: HTMLDivElement = div({});
	private _channelNames: string = "";
	public readonly container: HTMLDivElement = div({ class: "editor-controls audioEffectsPanel" }, this._title, this._controls);

	constructor(private readonly _doc: SongDocument) {
		this._volumeSlider = new Slider(input({ style: "margin: 0;", type: "range", min: "0", max: "200", value: "100", step: "1" }), _doc,
			(oldValue: number, newValue: number) => this._change((track) => { track.volume = newValue / 100; }, oldValue != newValue), true);
		this._controls.appendChild(div({ class: "selectRow" }, span({}, "Volume:"), this._volumeSlider.container));

		// O editor de EQ dos instrumentos mexe em "channels[canal].instruments[atual]". Aqui ele recebe um documento
		// de faz de conta em que esse instrumento é o da faixa, num canal depois de todos os de verdade.
		const editor: AudioTrackEffectsEditor = this;
		const fakeDocument: SongDocument = new Proxy(_doc, {
			get(target: any, name: string | symbol): any {
				if (name == "song") return editor._fakeSong();
				if (name == "channel") return target.song.channels.length;
				if (name == "getCurrentInstrument") return () => 0;
				const value: any = target[name];
				return typeof value == "function" ? value.bind(target) : value;
			},
		});
		this._eqEditor = new FilterEditor(fakeDocument, false, false, false, { width: 240, height: 90 });
		this._controls.appendChild(div({ class: "audioEqRow" }, span({ class: "tip", onclick: () => _doc.openPrompt("eqFilter") }, "EQ:"), this._eqEditor.container));

		this._controls.appendChild(div({ class: "selectRow" }, span({ class: "tip", onclick: () => _doc.openPrompt("effects") }, "Effects:"), div({ class: "selectContainer" }, this._effectsSelect)));
		this._effectsSelect.addEventListener("change", this._whenEffectChosen);
		for (const effect of audioEffects) for (const setting of effect.settings) this._addRow(effect, setting);
	}

	private _fakeSong(): Song {
		const song: Song = this._doc.song;
		const rack: Instrument | null = this._rack();
		return new Proxy(song, {
			get(target: any, name: string | symbol): any {
				if (name == "channels") return target.channels.concat({ instruments: [rack] });
				return target[name];
			},
		});
	}

	private _track(): AudioTrack | null {
		return this._doc.song.audioTracks[this.trackIndex] || null;
	}

	private _rack(): Instrument | null {
		const track: AudioTrack | null = this._track();
		return track == null ? null : track.rack;
	}

	private _change(mutate: (track: AudioTrack, rack: Instrument) => void, changed: boolean = true): ChangeAudioTracks {
		return new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => {
			const track: AudioTrack | undefined = tracks[this.trackIndex];
			if (track != undefined) mutate(track, track.rack);
		}, changed);
	}

	private _addRow(effect: AudioEffect, setting: AudioEffectSetting): void {
		const label: HTMLSpanElement = span({ class: "tip", onclick: () => this._doc.openPrompt(setting.tip) }, setting.label + ":");
		const isChannel: boolean = setting.name == "sidechainChannel";
		if (setting.options != undefined) {
			const menu: HTMLSelectElement = select();
			setting.options.forEach((name: string, index: number) => menu.appendChild(option({ value: String(index) }, name)));
			menu.addEventListener("change", () => {
				const value: number = parseInt(menu.value);
				this._doc.record(this._change((track, rack) => { (<any>rack)[setting.name] = value; }));
			});
			this._rows.push({
				effect: effect, setting: setting, row: div({ class: "selectRow" }, label, div({ class: "selectContainer" }, menu)),
				update: (rack: Instrument) => {
					if (isChannel) this._fillChannels(menu);
					menu.value = String((<any>rack)[setting.name]);
					if (menu.selectedIndex == -1) menu.selectedIndex = 0; // o canal escolhido não existe mais
				},
			});
		} else {
			const slider: Slider = new Slider(input({ style: "margin: 0;", type: "range", min: String(setting.min), max: String(setting.max), value: String(setting.min), step: "1" }), this._doc,
				(oldValue: number, newValue: number) => this._change((track, rack) => { (<any>rack)[setting.name] = newValue; }, oldValue != newValue), setting.middle == true);
			this._rows.push({
				effect: effect, setting: setting, row: div({ class: "selectRow" }, label, slider.container),
				update: (rack: Instrument) => {
					const value: number = (<any>rack)[setting.name];
					slider.updateValue(value);
					slider.input.title = setting.describe != undefined ? setting.describe(value) : String(value);
				},
			});
		}
		this._controls.appendChild(this._rows[this._rows.length - 1].row);
	}

	private _fillChannels(menu: HTMLSelectElement): void {
		const song: Song = this._doc.song;
		const names: string[] = ["(none)"];
		for (let i: number = 0; i < song.pitchChannelCount + song.noiseChannelCount; i++) {
			names.push((i + 1) + ". " + (song.channels[i].name != "" ? song.channels[i].name : i < song.pitchChannelCount ? "Pitch" : "Drums"));
		}
		if (names.join("|") == this._channelNames) return;
		this._channelNames = names.join("|");
		while (menu.firstChild) menu.removeChild(menu.firstChild);
		names.forEach((name: string, index: number) => menu.appendChild(option({ value: String(index - 1) }, name)));
	}

	private _whenEffectChosen = (): void => {
		const type: number = parseInt(this._effectsSelect.value);
		this._effectsSelect.selectedIndex = 0;
		if (isNaN(type)) return;
		this._doc.record(this._change((track, rack) => { rack.effects ^= 1 << type; }));
	}

	public render(): void {
		const track: AudioTrack | null = this._track();
		this._controls.style.display = track == null ? "none" : "";
		if (track == null) {
			this._title.textContent = "Add an audio track to use effects";
			return;
		}
		const rack: Instrument = track.rack;
		this._title.textContent = "Audio Track A" + (this.trackIndex + 1);
		this._volumeSlider.updateValue(Math.round(track.volume * 100));
		this._volumeSlider.input.title = Math.round(track.volume * 100) + "%";
		this._eqEditor.render();

		let onCount: number = 0;
		while (this._effectsSelect.firstChild) this._effectsSelect.removeChild(this._effectsSelect.firstChild);
		const header: HTMLOptionElement = option({ value: "" }, "");
		this._effectsSelect.appendChild(header);
		for (const effect of audioEffects) {
			const on: boolean = (rack.effects & (1 << effect.type)) != 0;
			if (on) onCount++;
			this._effectsSelect.appendChild(option({ value: String(effect.type) }, (on ? "✓ " : "\u2003 ") + Config.effectNames[effect.type]));
		}
		header.textContent = onCount == 0 ? "add..." : onCount + " on";
		this._effectsSelect.selectedIndex = 0;

		for (const item of this._rows) {
			const isSidechainDetail: boolean = item.setting.name == "sidechainDuck" || item.setting.name == "sidechainLength";
			const shown: boolean = (rack.effects & (1 << item.effect.type)) != 0 && (!isSidechainDetail || rack.sidechainChannel >= 0);
			item.row.style.display = shown ? "" : "none";
			if (shown) item.update(rack);
		}
	}
}
