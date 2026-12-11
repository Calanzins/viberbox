// ViberBox: janela "Instrument Library". No topo, salva o instrumento selecionado com um nome;
// embaixo, a lista dos instrumentos salvos do mesmo tipo do canal (pitch, noise ou mod), com
// Load, Rename e Delete. Nada é apagado sozinho.

import { Channel, Instrument } from "../synth/synth";
import { SongDocument } from "./SongDocument";
import { SongEditor } from "./SongEditor";
import { Prompt } from "./Prompt";
import { ChangePasteInstrument } from "./changes";
import { HTML } from "imperative-html/dist/esm/elements-strict";
import { LibraryInstrument, LibraryInstrumentKind, deleteLibraryInstrument, findLibraryInstrumentByName, getLibraryInstruments, renameLibraryInstrument, saveLibraryInstrument, songHasCustomSample } from "./InstrumentLibrary";

const { button, div, h2, p, input, span } = HTML;

export class InstrumentLibraryPrompt implements Prompt {
	private readonly _nameInput: HTMLInputElement = input({ type: "text", maxlength: "40", placeholder: "Instrument name", style: "flex: 1; min-width: 0;" });
	private readonly _saveButton: HTMLButtonElement = button({ style: "width: auto; padding: 0 12px; margin-left: 4px;" }, "Save");
	private readonly _saveMessage: HTMLDivElement = div({ style: "min-height: 1.2em; margin: 2px 0; font-size: 0.9em; opacity: 0.8;" });
	private readonly _listContainer: HTMLDivElement = div();
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });
	private readonly _kind: LibraryInstrumentKind;

	public readonly container: HTMLDivElement;

	constructor(private _doc: SongDocument, private _editor: SongEditor) {
		this._kind = this._doc.song.getChannelIsMod(this._doc.channel) ? "mod" : (this._doc.song.getChannelIsNoise(this._doc.channel) ? "noise" : "pitch");
		const kindText: string = this._kind == "mod" ? "mod" : (this._kind == "noise" ? "drum/noise" : "pitch");
		this.container = div({ class: "prompt", style: "width: 300px;" },
			h2("Instrument Library"),
			p({ style: "text-align: left; margin: 0.3em 0;" }, "Save the selected instrument to use it again in any song."),
			div({ style: "display: flex; flex-direction: row; align-items: center; margin: 4px 0;" }, this._nameInput, this._saveButton),
			this._saveMessage,
			div({ style: "max-height: 340px; overflow-y: auto;" },
				this._listContainer,
				p({ style: "text-align: left; font-size: 0.9em; opacity: 0.8;" }, "Showing " + kindText + " instruments only, since they only work in " + kindText + " channels. Instruments live in this browser: clearing your browser data erases them. If an instrument uses a sample the song doesn't have, Load adds it and reloads the page."),
			),
			this._cancelButton,
		);
		this._cancelButton.addEventListener("click", this._close);
		this._saveButton.addEventListener("click", this._save);
		this._nameInput.addEventListener("keydown", this._whenNameKeyDown);
		this._fillList();
		setTimeout(() => { this._nameInput.focus(); }, 0);
	}

	// As teclas digitadas no nome não viram atalhos do editor (menos o Esc); Enter salva.
	private _whenNameKeyDown = (event: KeyboardEvent): void => {
		if (event.key == "Escape") return;
		event.stopPropagation();
		if (event.key == "Enter") this._save();
	}

	private _currentInstrument(): Instrument {
		const channel: Channel = this._doc.song.channels[this._doc.channel];
		return channel.instruments[this._doc.getCurrentInstrument()];
	}

	// Mesmo formato do Copy de instrumento, com a marca de tipo de canal.
	private _currentInstrumentJson(): any {
		const json: any = this._currentInstrument().toJsonObject();
		json["isDrum"] = this._doc.song.getChannelIsNoise(this._doc.channel);
		json["isMod"] = this._doc.song.getChannelIsMod(this._doc.channel);
		return json;
	}

	private _save = (): void => {
		const name: string = this._nameInput.value.trim().substring(0, 40);
		if (name == "") {
			this._saveMessage.textContent = "Type a name first.";
			return;
		}
		const existing: LibraryInstrument | null = findLibraryInstrumentByName(name);
		if (existing != null && !window.confirm("An instrument named \"" + existing.name + "\" already exists. Replace it with the selected instrument?")) {
			return;
		}
		const saved: LibraryInstrument | null = saveLibraryInstrument(name, this._kind, this._currentInstrumentJson(), existing);
		if (saved == null) return;
		this._saveMessage.textContent = "Saved \"" + saved.name + "\"" + (saved.sampleNames.length > 0 ? " (uses the sample " + saved.sampleNames.join(", ") + ")." : ".");
		this._nameInput.value = "";
		this._fillList();
	}

	// Carrega no instrumento selecionado. Se faltar algum sample na música, adiciona e recarrega.
	private _load(item: LibraryInstrument): void {
		const json: any = JSON.parse(JSON.stringify(item.json));
		const missing: string[] = item.sampleNames.filter((name) => !songHasCustomSample(name));
		if (missing.length > 0) {
			if (!window.confirm("\"" + item.name + "\" uses the sample " + missing.join(", ") + ", which this song doesn't have yet. Add it to the song? The page will reload (your song is kept).")) return;
			this._editor.addSamplesAndApplyAfterReload(item.sampleLinks, { instrumentJson: json, sampleNames: item.sampleNames });
			return;
		}
		this._doc.prompt = null;
		this._doc.record(new ChangePasteInstrument(this._doc, this._currentInstrument(), json), true);
	}

	private _fillList(): void {
		while (this._listContainer.firstChild) this._listContainer.removeChild(this._listContainer.firstChild);
		const items: LibraryInstrument[] = getLibraryInstruments().filter((item) => item.kind == this._kind);
		if (items.length == 0) {
			this._listContainer.appendChild(p("No saved instruments of this type yet. Type a name above and click Save!"));
		}
		for (const item of items) {
			this._addEntry(item);
		}
	}

	private _addEntry(item: LibraryInstrument): void {
		const nameInput: HTMLInputElement = input({ type: "text", maxlength: "40", value: item.name, style: "flex: 1; min-width: 0; font-weight: bold;" });
		const renameButton: HTMLButtonElement = button({ style: "width: auto; padding: 0 8px; margin-left: 4px;" }, "Rename");
		const details: string = (item.json["type"] != undefined ? item.json["type"] : "instrument") + (item.sampleNames.length > 0 ? " · sample: " + item.sampleNames.join(", ") : "");
		const infoLabel: HTMLSpanElement = span({ style: "font-size: 0.85em; opacity: 0.7;" }, details);
		const loadButton: HTMLButtonElement = button({ style: "flex: 1; margin-right: 2px;", title: "Replace the selected instrument with this one" }, "Load");
		const deleteButton: HTMLButtonElement = button({ style: "flex: 1; margin-left: 2px;" }, "Delete");

		loadButton.addEventListener("click", () => this._load(item));

		const rename = (): void => {
			const newName: string = nameInput.value.trim().substring(0, 40);
			if (newName == "" || newName == item.name) {
				nameInput.value = item.name;
				return;
			}
			const other: LibraryInstrument | null = findLibraryInstrumentByName(newName);
			if (other != null && other.id != item.id) {
				window.alert("There is already an instrument named \"" + other.name + "\".");
				nameInput.value = item.name;
				return;
			}
			item = renameLibraryInstrument(item, newName);
			nameInput.value = item.name;
		};
		renameButton.addEventListener("click", rename);
		nameInput.addEventListener("keydown", (event: KeyboardEvent) => {
			if (event.key == "Escape") return;
			event.stopPropagation();
			if (event.key == "Enter") rename();
		});

		deleteButton.addEventListener("click", () => {
			if (!window.confirm("Delete \"" + item.name + "\" from the library? This can't be undone.")) return;
			deleteLibraryInstrument(item);
			this._fillList();
		});

		this._listContainer.appendChild(div({ style: "margin: 6px 0; padding-bottom: 6px; border-bottom: 1px solid var(--ui-widget-background, #444);" },
			div({ style: "display: flex; flex-direction: row; align-items: center; margin: 2px 0;" }, nameInput, renameButton),
			infoLabel,
			div({ style: "display: flex; flex-direction: row; margin: 2px 0;" }, loadButton, deleteButton),
		));
	}

	private _close = (): void => {
		this._doc.undo();
	}

	public cleanUp = (): void => {
		this._cancelButton.removeEventListener("click", this._close);
		this._saveButton.removeEventListener("click", this._save);
		this._nameInput.removeEventListener("keydown", this._whenNameKeyDown);
	}
}
