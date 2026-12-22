// ViberBox: janela "Audio Files". Mostra os arquivos de áudio guardados neste navegador (gravações, áudios das
// faixas e samples), quanto espaço usam e quais nenhuma música usa mais, para poder apagar.

import { SongDocument } from "./SongDocument";
import { Prompt } from "./Prompt";
import { EditorConfig } from "./EditorConfig";
import { HTML } from "imperative-html/dist/esm/elements-strict";
import { listLocalSampleUrls, deleteLocalSamples, loadLocalSample, localSampleNameOf, localSampleSizeOf } from "../synth/LocalSamples";
import { audioSourcesOf } from "../synth/AudioClips";

const { button, div, h2, p, span } = HTML;

function describeSize(bytes: number): string {
	return bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + " GB" : bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1000)) + " KB";
}

export class AudioFilesPrompt implements Prompt {
	private readonly _summary: HTMLDivElement = div({ style: "margin: 4px 0;" }, "Loading...");
	private readonly _list: HTMLDivElement = div({ style: "max-height: 300px; overflow-y: auto; text-align: left;" });
	private readonly _deleteUnusedButton: HTMLButtonElement = button({ style: "width: 100%; margin-top: 4px; display: none;" });
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });
	private _player: HTMLAudioElement | null = null;
	private _playingButton: HTMLButtonElement | null = null;

	public readonly container: HTMLDivElement = div({ class: "prompt", style: "width: 320px; max-width: 95vw; box-sizing: border-box;" },
		h2("Audio Files"),
		this._summary,
		this._list,
		this._deleteUnusedButton,
		p({ style: "font-size: 0.85em; opacity: 0.8;" }, "These files live only in this browser. \"Not used\" means that the open song, My Songs and Recent Songs don't use them. Songs you only kept as a link can't be checked: export the ones you care about as song + samples (.zip)."),
		this._cancelButton,
	);

	constructor(private _doc: SongDocument) {
		this._cancelButton.addEventListener("click", this._close);
		this._fill();
	}

	// Procura o endereço no texto de tudo o que este navegador guarda (My Songs, Recent Songs...) e na música aberta.
	// Nas faixas de áudio ele aparece codificado uma vez a mais do que nos samples, então procura dos dois jeitos.
	private _findUsed(urls: string[]): Set<string> {
		const texts: string[] = [this._doc.song.toBase64String()];
		for (let i: number = 0; i < localStorage.length; i++) texts.push(localStorage.getItem(localStorage.key(i)!) || "");
		for (let i: number = 0; i < sessionStorage.length; i++) texts.push(sessionStorage.getItem(sessionStorage.key(i)!) || ""); // Desfazer
		const used: Set<string> = new Set(audioSourcesOf(this._doc.song.audioTracks));
		const samples: string = (EditorConfig.customSamples || []).join("|");
		for (const url of urls) {
			const forms: string[] = [url, decodeURIComponent(url), encodeURIComponent(url)];
			if (forms.some((form) => samples.indexOf(form) != -1 || texts.some((text) => text.indexOf(form) != -1))) used.add(url);
		}
		return used;
	}

	private async _fill(): Promise<void> {
		let urls: string[];
		try {
			urls = await listLocalSampleUrls();
		} catch (error) {
			this._summary.textContent = "Couldn't read the files of this browser: " + error;
			return;
		}
		const used: Set<string> = this._findUsed(urls);
		const total: number = urls.reduce((sum, url) => sum + localSampleSizeOf(url), 0);
		let free: string = "";
		if (navigator.storage != undefined && navigator.storage.estimate != undefined) {
			const estimate: StorageEstimate = await navigator.storage.estimate();
			if (estimate.quota != undefined && estimate.usage != undefined) free = ", about " + describeSize(Math.max(0, estimate.quota - estimate.usage)) + " free";
		}
		this._summary.textContent = urls.length == 0 ? "No audio files stored yet." : urls.length + (urls.length == 1 ? " file, " : " files, ") + describeSize(total) + free;

		// Primeiro os que dão para apagar, e os maiores antes.
		urls.sort((a, b) => (used.has(a) ? 1 : 0) - (used.has(b) ? 1 : 0) || localSampleSizeOf(b) - localSampleSizeOf(a));
		while (this._list.firstChild) this._list.removeChild(this._list.firstChild);
		for (const url of urls) this._addEntry(url, used.has(url));

		const unused: string[] = urls.filter((url) => !used.has(url));
		this._deleteUnusedButton.style.display = unused.length > 0 ? "" : "none";
		this._deleteUnusedButton.textContent = "Delete the " + unused.length + " not used (" + describeSize(unused.reduce((sum, url) => sum + localSampleSizeOf(url), 0)) + ")";
		this._deleteUnusedButton.onclick = () => this._delete(unused, "Delete " + unused.length + " audio file" + (unused.length == 1 ? "" : "s") + " that no saved song uses?");
	}

	private _addEntry(url: string, used: boolean): void {
		const name: string = localSampleNameOf(url);
		const playButton: HTMLButtonElement = button({ style: "width: 28px; padding: 0; flex: none;", title: "Listen" }, "▶");
		const deleteButton: HTMLButtonElement = button({ style: "width: 28px; padding: 0; flex: none;", title: "Delete" }, "✕");
		playButton.addEventListener("click", () => this._togglePlay(url, playButton));
		deleteButton.addEventListener("click", () => this._delete([url], "Delete \"" + name + "\"?" + (used ? " A song in this browser uses it and will lose this sound." : "")));
		this._list.appendChild(div({ style: "display: flex; align-items: center; gap: 4px; margin: 3px 0;" },
			playButton,
			div({ style: "flex: 1; min-width: 0;" },
				div({ style: "overflow: hidden; text-overflow: ellipsis; white-space: nowrap;", title: name }, name),
				span({ style: "font-size: 0.8em; opacity: 0.7;" }, describeSize(localSampleSizeOf(url)) + (used ? " • in use" : " • not used")),
			),
			deleteButton,
		));
	}

	private async _delete(urls: string[], question: string): Promise<void> {
		if (!window.confirm(question + " This can't be undone.")) return;
		this._stopPlayer();
		await deleteLocalSamples(urls);
		await this._fill();
	}

	private async _togglePlay(url: string, playButton: HTMLButtonElement): Promise<void> {
		const wasPlaying: boolean = this._playingButton == playButton;
		this._stopPlayer();
		if (wasPlaying) return;
		const data: ArrayBuffer | null = await loadLocalSample(url);
		if (data == null) return;
		this._stopPlayer();
		const player: HTMLAudioElement = new Audio(URL.createObjectURL(new Blob([data])));
		this._player = player;
		this._playingButton = playButton;
		playButton.textContent = "■";
		player.onended = () => { if (this._player == player) this._stopPlayer(); };
		player.play().catch(() => { if (this._player == player) this._stopPlayer(); });
	}

	private _stopPlayer(): void {
		if (this._player != null) {
			this._player.pause();
			URL.revokeObjectURL(this._player.src);
		}
		if (this._playingButton != null) this._playingButton.textContent = "▶";
		this._player = null;
		this._playingButton = null;
	}

	private _close = (): void => {
		this._doc.undo();
	}

	public cleanUp = (): void => {
		this._stopPlayer();
		this._cancelButton.removeEventListener("click", this._close);
	}
}
