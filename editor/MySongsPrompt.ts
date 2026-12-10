// ViberBox: janela "My Songs". No topo, salva a música aberta com um nome; embaixo, a lista
// das músicas salvas, que nada apaga sozinho (diferente de Recent Songs, que guarda só as últimas).

import { SongDocument } from "./SongDocument";
import { SavedSong, SongRecovery } from "./SongRecovery";
import { Prompt } from "./Prompt";
import { ChangeSong, ChangeSongTitle } from "./changes";
import { HTML } from "imperative-html/dist/esm/elements-strict";

const { button, div, h2, p, iframe, input, span } = HTML;

export class MySongsPrompt implements Prompt {
	private readonly _nameInput: HTMLInputElement = input({ type: "text", maxlength: "30", placeholder: "Song name", style: "flex: 1; min-width: 0;" });
	private readonly _saveButton: HTMLButtonElement = button({ style: "width: auto; padding: 0 12px; margin-left: 4px;" }, "Save");
	private readonly _saveMessage: HTMLDivElement = div({ style: "min-height: 1.2em; margin: 2px 0; font-size: 0.9em; opacity: 0.8;" });
	private readonly _songContainer: HTMLDivElement = div();
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });

	public readonly container: HTMLDivElement = div({ class: "prompt", style: "width: 300px;" },
		h2("My Songs"),
		div({ style: "display: flex; flex-direction: row; align-items: center; margin: 4px 0;" }, this._nameInput, this._saveButton),
		this._saveMessage,
		div({ style: "max-height: 340px; overflow-y: auto;" },
			this._songContainer,
			p("Saved songs stay here until you delete them. They live in this browser only: clearing your browser data or switching computers erases them, so export the songs you care about! SONGS THAT USE SAMPLES WILL TAKE A WHILE TO LOAD."),
		),
		this._cancelButton,
	);

	constructor(private _doc: SongDocument) {
		this._nameInput.value = this._doc.song.title;
		this._cancelButton.addEventListener("click", this._close);
		this._saveButton.addEventListener("click", this._save);
		this._nameInput.addEventListener("keydown", this._whenNameKeyDown);
		this._fillList();
		setTimeout(() => { this._nameInput.focus(); this._nameInput.select(); }, 0);
	}

	// As teclas digitadas no nome não viram atalhos do editor (menos o Esc); Enter salva.
	private _whenNameKeyDown = (event: KeyboardEvent): void => {
		if (event.key == "Escape") return; // Esc continua fechando a janela.
		event.stopPropagation();
		if (event.key == "Enter") this._save();
	}

	// Salva a música aberta e fecha a janela. Se já existir uma com o mesmo nome, pergunta se substitui.
	private _save = (): void => {
		const name: string = this._nameInput.value.trim().substring(0, 30);
		if (name == "") {
			this._saveMessage.textContent = "Type a name first.";
			return;
		}
		const existing: SavedSong | null = SongRecovery.findSavedSongByName(name);
		if (existing != null && !window.confirm("A saved song named \"" + existing.name + "\" already exists. Replace it with the current song?")) {
			return;
		}
		const saved: SavedSong | null = SongRecovery.saveSong(name, this._doc.song.toBase64String(), existing);
		if (saved == null) return; // Sem espaço: o aviso já apareceu.
		// Fecha a janela. Se o nome mudou, a música aberta passa a ter o nome com que foi salva:
		// a troca é gravada no lugar da janela no histórico, para o Desfazer e a URL ficarem certos.
		if (this._doc.song.title != saved.name) {
			this._doc.prompt = null;
			this._doc.record(new ChangeSongTitle(this._doc, this._doc.song.title, saved.name), true);
		} else {
			this._doc.undo();
		}
	}

	private _fillList(): void {
		while (this._songContainer.firstChild) this._songContainer.removeChild(this._songContainer.firstChild);
		const songs: SavedSong[] = SongRecovery.getAllSavedSongs();
		if (songs.length == 0) {
			this._songContainer.appendChild(p("No saved songs yet. Type a name above and click Save!"));
		}
		for (const song of songs) {
			this._addSongEntry(song);
		}
	}

	private _addSongEntry(song: SavedSong): void {
		const nameInput: HTMLInputElement = input({ type: "text", maxlength: "30", value: song.name, style: "flex: 1; min-width: 0; font-weight: bold;" });
		const renameButton: HTMLButtonElement = button({ style: "width: auto; padding: 0 8px; margin-left: 4px;" }, "Rename");
		const dateLabel: HTMLSpanElement = span({ style: "font-size: 0.85em; opacity: 0.7;" }, "Saved " + new Date(song.time).toLocaleString());
		const openButton: HTMLButtonElement = button({ style: "flex: 1; margin-right: 2px;" }, "Open");
		const previewButton: HTMLButtonElement = button({ style: "flex: 1; margin: 0 2px;" }, "Preview");
		const deleteButton: HTMLButtonElement = button({ style: "flex: 1; margin-left: 2px;" }, "Delete");
		const playerHolder: HTMLDivElement = div();

		// Abre no editor, do mesmo jeito que o Import (e recarrega sozinho se a música usar samples).
		openButton.addEventListener("click", () => {
			const data: string | null = SongRecovery.getSavedSongData(song);
			if (data == null) return;
			this._doc.prompt = null;
			this._doc.goBackToStart();
			this._doc.record(new ChangeSong(this._doc, data), true, true);
		});

		// O player só é criado ao clicar, para a janela não travar com muitas músicas.
		previewButton.addEventListener("click", () => {
			const data: string | null = SongRecovery.getSavedSongData(song);
			if (data == null) return;
			const player: HTMLIFrameElement = iframe({ style: "width: 100%; height: 60px; border: none; display: block;" });
			player.src = "player/" + (OFFLINE ? "index.html" : "") + "#song=" + data;
			playerHolder.appendChild(player);
			previewButton.disabled = true;
		});

		const rename = (): void => {
			const newName: string = nameInput.value.trim().substring(0, 30);
			if (newName == "" || newName == song.name) {
				nameInput.value = song.name;
				return;
			}
			const other: SavedSong | null = SongRecovery.findSavedSongByName(newName);
			if (other != null && other.id != song.id) {
				window.alert("There is already a saved song named \"" + other.name + "\".");
				nameInput.value = song.name;
				return;
			}
			song = SongRecovery.renameSavedSong(song, newName);
			nameInput.value = song.name;
		};
		renameButton.addEventListener("click", rename);
		nameInput.addEventListener("keydown", (event: KeyboardEvent) => {
			if (event.key == "Escape") return; // Esc continua fechando a janela.
			event.stopPropagation();
			if (event.key == "Enter") rename();
		});

		deleteButton.addEventListener("click", () => {
			if (!window.confirm("Delete \"" + song.name + "\" from My Songs? This can't be undone.")) return;
			SongRecovery.deleteSavedSong(song);
			this._fillList();
		});

		this._songContainer.appendChild(div({ style: "margin: 6px 0; padding-bottom: 6px; border-bottom: 1px solid var(--ui-widget-background, #444);" },
			div({ style: "display: flex; flex-direction: row; align-items: center; margin: 2px 0;" }, nameInput, renameButton),
			dateLabel,
			div({ style: "display: flex; flex-direction: row; margin: 2px 0;" }, openButton, previewButton, deleteButton),
			playerHolder,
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
