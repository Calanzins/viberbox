// ViberBox (faixas de áudio): a tela de áudio, que cobre a área das notas quando a aba "Audio" está ligada.
//
// Mouse nos clipes (como na Playlist do FL Studio):
//   arrastar = mover (gruda na grade do Rhythm; apertar Shift depois de começar solta da grade)
//   Shift + arrastar = copiar          Alt + arrastar = deslizar o som por dentro do clipe
//   bordas = aparar                    cantos de cima = fade          linha = volume
//   botão direito = apagar (arrastando, apaga vários)
//   Shift + botão direito arrastando, ou a ferramenta ✂ = cortar (Alt solta da grade)
//   Ctrl + arrastar = selecionar com retângulo; Ctrl + clique = juntar à seleção
//
// Dedo: um toque seleciona o clipe; o clipe selecionado pode ser arrastado, aparado etc.; fora dele, o dedo
// rola a tela. Dois dedos = zoom e rolagem. Os botões Move / Cut / Delete dizem o que o dedo faz.

import { HTML } from "imperative-html/dist/esm/elements-strict";
import { Config } from "../synth/SynthConfig";
import { AudioClip, AudioTrack, audioTrackCountMax, audioTracksToJsonObject, audioSourceName, audioSourceEvents, getAudioSource, getAudioSourceStatus, clipGainMax, AudioSourceStatus, AudioSourceData, decodeAndSetAudioSource } from "../synth/AudioClips";
import { storeLocalSample } from "../synth/LocalSamples";
import { ColorConfig } from "./ColorConfig";
import { SongDocument } from "./SongDocument";
import { ChangeAudioTracks, ChangeBarCount, ChangeLoop } from "./changes";
import { ChangeGroup } from "./Change";
import { isAudioFile, addLocalAudioFilesAndReload } from "./AddSamplesPrompt";
import { AudioTrackEffectsEditor } from "./AudioTrackEffectsEditor";
import { isMobile } from "./EditorConfig";
import { splitClip, trimLeft, trimRight, slipClip, renderClips, encodeWav, peakOfClip } from "./AudioClipEditing";
import { MicRecorder, MicRecording } from "./MicRecorder";

const { div, button, span, input, canvas } = HTML;

const recordingNamePrefix: string = "Recording ";

type GestureMode = "move" | "copy" | "slip" | "trimLeft" | "trimRight" | "fadeIn" | "fadeOut" | "volume" | "erase" | "cut" | "select";

const gestureCursors: { [mode in GestureMode]: string } = {
	move: "grabbing", copy: "copy", slip: "ew-resize", trimLeft: "ew-resize", trimRight: "ew-resize",
	fadeIn: "ew-resize", fadeOut: "ew-resize", volume: "ns-resize", erase: "not-allowed", cut: "crosshair", select: "crosshair",
};

// Um gesto do mouse em andamento. Enquanto ele dura, os clipes mudam de verdade (dá para ouvir tocando);
// a cada movimento tudo volta ao que era em "before" e a mudança é refeita, e só ao soltar vira um Desfazer.
interface Gesture {
	mode: GestureMode;
	clip: AudioClip | null; // o clipe em que o mouse segurou
	tracks: AudioTrack[];
	before: AudioClip[][];
	values: Map<AudioClip, AudioClip>;
	beforeJson: string;
	targets: AudioClip[];
	copies: AudioClip[];
	erased: Set<AudioClip>;
	baseSelection: AudioClip[];
	startX: number; // em pixels do conteúdo, para a rolagem não atrapalhar
	startY: number;
	lastX: number;
	lastY: number;
	moved: boolean;
	shiftReleased: boolean;
	cuts: { trackIndex: number, parts: number }[];
}

export class AudioTrackEditor {
	private static _laneHeight: number = 96;
	// Os clipes ficam abaixo de uma tirinha com a etiqueta da faixa (assim ela não cobre o começo da música).
	private static _clipTop: number = 18;
	private static readonly _rulerHeight: number = 20;
	private static readonly _maxBeatWidth: number = 400; // zoom máximo, em pixels por batida

	private readonly _fileInput: HTMLInputElement = input({ type: "file", accept: "audio/*,.wav,.mp3,.ogg,.flac,.m4a", multiple: true, style: "display: none;" });
	private readonly _addTrackButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Add an audio track (for vocals and other recordings)" }, "+ Audio track");
	private readonly _extendButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button" });
	private readonly _hint: HTMLSpanElement = span({}, "Drag audio files here");
	private readonly _footer: HTMLDivElement = div({ class: "audioTrackFooter" }, this._addTrackButton, this._extendButton, this._hint);

	// Botões que ficam na tirinha de cima, ao lado das abas (o SongEditor coloca lá).
	private readonly _moveToolButton: HTMLButtonElement = button({ class: "audioTrackButton audioTouchOnly", type: "button", title: "Select, move and trim clips" }, "Move");
	private readonly _eraseToolButton: HTMLButtonElement = button({ class: "audioTrackButton audioTouchOnly", type: "button", title: "Delete the clips you touch" }, "Delete");
	private readonly _cutButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Cut tool: click a clip or slide across clips to cut them (or Shift + right-drag anytime)" }, "✂");
	private readonly _zoomOutButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Zoom out (Ctrl + mouse wheel)" }, "−");
	private readonly _zoomInButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Zoom in (Ctrl + mouse wheel)" }, "+");
	private readonly _sameSizeButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Same size as the bars below" }, "1:1");
	private readonly _fitButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Show the whole song" }, "Fit");
	public readonly controls: HTMLDivElement = div({ class: "audioViewControls" }, this._moveToolButton, this._cutButton, this._eraseToolButton, this._zoomOutButton, this._zoomInButton, this._sameSizeButton, this._fitButton);

	private readonly _ruler: HTMLCanvasElement = canvas({ class: "audioRuler", title: "Click to move the song position" });
	private readonly _lanes: HTMLDivElement = div({ style: "position: relative;" });
	private readonly _songEnd: HTMLDivElement = div({ class: "audioSongEnd" });
	private readonly _playhead: HTMLDivElement = div({ class: "audioPlayhead" });
	private readonly _overlay: HTMLDivElement = div({ class: "audioOverlay" }); // retângulo de seleção e marcas de corte
	private readonly _recordRegion: HTMLDivElement = div({ class: "audioRecordRegion", style: "display: none;" });
	private readonly _content: HTMLDivElement = div({ class: "audioContent" }, this._ruler, this._lanes, this._footer, this._songEnd, this._recordRegion, this._overlay, this._playhead);
	private readonly _scroll: HTMLDivElement = div({ class: "audioScroll" }, this._content);
	// Barra que aparece embaixo quando há clipes selecionados.
	private readonly _selectionLabel: HTMLSpanElement = span({});
	private readonly _muteClipsButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button" }, "Mute");
	private readonly _reverseButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Play the selected clips backwards" }, "Reverse");
	private readonly _normalizeButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Raise or lower each selected clip so its loudest point sits just below the maximum (click again to undo it)" }, "Normalize");
	private readonly _duplicateButton: HTMLButtonElement = button({ class: "audioTrackButton audioTouchOnly", type: "button", title: "Copy the selected clips right after them" }, "Copy");
	private readonly _sampleButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Use this clip as an instrument: it becomes a custom sample, in the instrument's Type menu (the page reloads)" }, "→ Sample");
	private readonly _joinButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Turn the selected clips into a single new audio clip" }, "Join");
	private readonly _deleteClipsButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Delete the selected clips (Delete)" }, "Delete");
	// Ajuste fino do atraso, para clipes gravados pelo microfone.
	private readonly _earlierButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Voice sounds late? Move it 10 ms earlier. Also used for the next recordings." }, "◀");
	private readonly _laterButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Voice sounds early? Move it 10 ms later. Also used for the next recordings." }, "▶");
	private readonly _timingLabel: HTMLSpanElement = span({});
	private readonly _timingGroup: HTMLSpanElement = span({ class: "audioTimingGroup" }, this._earlierButton, this._timingLabel, this._laterButton);

	// Barra que aparece embaixo enquanto grava.
	private readonly _recordStatus: HTMLSpanElement = span({});
	private readonly _recordLevel: HTMLDivElement = div({ class: "audioRecordLevelFill" });
	private readonly _stopRecordButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Stop and keep the recording (Space)" }, "■ Stop");
	private readonly _cancelRecordButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Stop and throw the recording away" }, "Cancel");
	private readonly _recordBar: HTMLDivElement = div({ class: "audioSelectionBar audioRecordBar", style: "display: none;" },
		this._recordStatus, div({ class: "audioRecordLevel", title: "Microphone level" }, this._recordLevel), this._stopRecordButton, this._cancelRecordButton);
	private readonly _selectionBar: HTMLDivElement = div({ class: "audioSelectionBar", style: "display: none;" },
		this._selectionLabel, this._muteClipsButton, this._normalizeButton, this._reverseButton, this._duplicateButton, this._joinButton, this._sampleButton, this._timingGroup, this._deleteClipsButton);
	public readonly container: HTMLDivElement = div({ class: "audioTrackEditor noSelection", style: "display: none;" }, this._scroll, this._selectionBar, this._recordBar, this._fileInput);

	private _visible: boolean = false;
	private _barWidth: number = 0; // zoom: pixels por compasso
	private _sameSize: boolean = true; // compassos do mesmo tamanho dos quadradinhos de baixo (botão 1:1)
	private _barsBelow: HTMLElement | null = null; // a área dos canais, que rola para os lados
	private _mutesBelow: HTMLElement | null = null; // a coluna dos alto-falantes, antes do compasso 1
	private _aligned: boolean = false; // o compasso 1 daqui está bem em cima do compasso 1 de baixo
	private _belowScroll: number = -1; // última rolagem que esta tela mandou para baixo
	private _drawRequested: boolean = false;
	private _lastPlayhead: number = -1;
	private _visibleClips: { clip: AudioClip, left: number, width: number, picture: HTMLCanvasElement, element: HTMLElement, drawn: string }[] = [];
	// Resumo da onda (mínimo e máximo a cada 256 amostras), para desenhar arquivos longos rápido.
	private readonly _peaks: WeakMap<AudioSourceData, Float32Array> = new WeakMap();

	private _renderedKey: string = "";
	private _fileTargetTrack: number = 0;

	private _gesture: Gesture | null = null;
	private _gestureEndTime: number = 0;
	private _selection: AudioClip[] = [];
	private _tool: "move" | "cut" | "erase" = "move";
	private _touchMode: boolean = false;
	private _lastTouchTime: number = 0;
	private _pinch: { distance: number, centerX: number, centerY: number } | null = null;
	public readonly effects: AudioTrackEffectsEditor;
	private _joining: boolean = false;

	// Gravação do microfone.
	public onRecordingChanged: ((recording: boolean) => void) | null = null;
	private _recorder: MicRecorder | null = null;
	private _recordState: "off" | "opening" | "recording" | "saving" = "off";
	private _recordTrack: AudioTrack | null = null;
	private _recordTrackIndex: number = 0;
	private _recordBar0: number = 0; // compasso em que a gravação começou
	private _recordTimer: number = 0;
	private _savedLoop: number[] = [];

	constructor(private readonly _doc: SongDocument) {
		this.effects = new AudioTrackEffectsEditor(_doc);
		this._setTool("move");
		if (isMobile || window.matchMedia("(pointer: coarse)").matches) this._setTouchMode();
		this._addTrackButton.addEventListener("click", this._whenAddTrack);
		this._fileInput.addEventListener("change", this._whenFilesChosen);
		this.container.addEventListener("contextmenu", (event: Event) => event.preventDefault());
		// O botão direito pode ser solto fora desta tela no fim de um corte: também não abre o menu lá.
		document.addEventListener("contextmenu", (event: Event) => {
			if (this._gesture != null || performance.now() - this._gestureEndTime < 200) event.preventDefault();
		}, true);
		document.addEventListener("keydown", this._whenKeyPressed, true);
		this._scroll.addEventListener("mousedown", this._whenPressed);
		this._scroll.addEventListener("touchstart", this._whenTouched, { passive: false });
		this._cutButton.addEventListener("click", () => this._setTool(this._tool == "cut" ? "move" : "cut"));
		this._moveToolButton.addEventListener("click", () => this._setTool("move"));
		this._eraseToolButton.addEventListener("click", () => this._setTool(this._tool == "erase" ? "move" : "erase"));
		this._normalizeButton.addEventListener("click", this._normalizeClips);
		this._duplicateButton.addEventListener("click", this._duplicateClips);
		this._sampleButton.addEventListener("click", this._useAsSample);
		this._muteClipsButton.addEventListener("click", this._toggleMuteClips);
		this._reverseButton.addEventListener("click", this._reverseClips);
		this._joinButton.addEventListener("click", this._joinClips);
		this._deleteClipsButton.addEventListener("click", this._deleteClips);
		this._earlierButton.addEventListener("click", () => this._changeTiming(-10));
		this._laterButton.addEventListener("click", () => this._changeTiming(10));
		this._stopRecordButton.addEventListener("click", () => this._stopRecording(true));
		this._cancelRecordButton.addEventListener("click", () => this._stopRecording(false));
		document.addEventListener("mousemove", this._whenMouseMoved);
		document.addEventListener("mouseup", this._whenMouseReleased);
		audioSourceEvents.addEventListener("change", () => { this._renderedKey = ""; this.render(); });
		this._zoomInButton.addEventListener("click", () => this._zoom(1.5));
		this._zoomOutButton.addEventListener("click", () => this._zoom(1 / 1.5));
		this._fitButton.addEventListener("click", this._fit);
		this._sameSizeButton.addEventListener("click", this._setSameSize);
		this._extendButton.addEventListener("click", this._extendSong);
		this._ruler.addEventListener("mousedown", this._whenRulerPressed);
		this._scroll.addEventListener("scroll", () => {
			this._requestDraw();
			this._scrollBelow();
		});
		this._scroll.addEventListener("wheel", this._whenWheel, { passive: false });
		this._scroll.addEventListener("dragover", this._whenFileDraggedOver);
		this._scroll.addEventListener("drop", this._whenFileDropped);
		if (typeof ResizeObserver != "undefined") new ResizeObserver(() => { if (this._visible) this.render(); }).observe(this._scroll);
	}

	// O SongEditor avisa onde estão os compassos de baixo, para esta tela se alinhar com eles.
	public linkBarsBelow(bars: HTMLElement, mutes: HTMLElement): void {
		this._barsBelow = bars;
		this._mutesBelow = mutes;
		bars.addEventListener("scroll", () => {
			// Ignora a rolagem que esta própria tela causou.
			if (!this._visible || !this._sameSize || !this._aligned || Math.abs(bars.scrollLeft - this._belowScroll) < 1) return;
			this._belowScroll = bars.scrollLeft;
			this._scroll.scrollLeft = bars.scrollLeft;
		});
	}

	private _scrollBelow(): void {
		if (!this._visible || !this._sameSize || !this._aligned || this._barsBelow == null) return;
		if (Math.abs(this._barsBelow.scrollLeft - this._scroll.scrollLeft) < 1) return;
		this._barsBelow.scrollLeft = this._scroll.scrollLeft;
		this._belowScroll = this._barsBelow.scrollLeft; // o navegador limita se não couber
	}

	// Deixa à esquerda o espaço da coluna dos alto-falantes. Nos layouts em que os canais ficam ao lado
	// (e não embaixo), não há com o que alinhar.
	private _align(): void {
		let gap: number = 0;
		this._aligned = false;
		if (this._barsBelow != null && this._mutesBelow != null) {
			const offset: number = this._barsBelow.getBoundingClientRect().left + this._mutesBelow.offsetWidth - this.container.getBoundingClientRect().left;
			if (offset >= 0 && offset <= 64) {
				gap = offset;
				this._aligned = true;
			}
		}
		this.container.style.paddingLeft = gap + "px";
	}

	private _setSameSize = (): void => {
		this._sameSize = true;
		this.render();
		if (this._aligned && this._barsBelow != null) this._scroll.scrollLeft = this._barsBelow.scrollLeft;
	}

	public get visible(): boolean {
		return this._visible;
	}

	public setVisible(visible: boolean): void {
		if (this._visible == visible) return;
		this._visible = visible;
		this.container.style.display = visible ? "" : "none";
		this._cancelGesture();
		if (visible) {
			this._renderedKey = "";
			this.render();
			if (this._sameSize) this._setSameSize();
			this._lastPlayhead = -1;
			window.requestAnimationFrame(this._animate);
		}
	}

	private _partsPerBar(): number {
		return this._doc.song.beatsPerBar * Config.partsPerBeat;
	}

	private _pixelsPerPart(): number {
		return this._barWidth / this._partsPerBar();
	}

	private _secondsPerPart(): number {
		return 60.0 / (this._doc.song.tempo * Config.partsPerBeat);
	}

	// Tamanho do passo da grade (o mesmo das notas, pelo Rhythm da música).
	private _snapParts(): number {
		return Config.partsPerBeat / Config.rhythms[this._doc.song.rhythm].stepsPerBeat;
	}

	private _snap(parts: number, free: boolean): number {
		if (free) return Math.max(0, Math.round(parts * 100) / 100);
		const step: number = this._snapParts();
		return Math.max(0, Math.round(parts / step) * step);
	}

	private _whenAddTrack = (): void => {
		if (this._doc.song.audioTracks.length >= audioTrackCountMax) {
			alert("A song can have up to " + audioTrackCountMax + " audio tracks.");
			return;
		}
		this.effects.trackIndex = this._doc.song.audioTracks.length;
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => { tracks.push(new AudioTrack()); }));
	}

	private _deleteTrack(trackIndex: number): void {
		const track: AudioTrack = this._doc.song.audioTracks[trackIndex];
		if (track == undefined) return;
		if (track.clips.length > 0 && !window.confirm("Delete audio track " + (trackIndex + 1) + " and its " + track.clips.length + " clip" + (track.clips.length > 1 ? "s" : "") + "? (Undo brings it back.)")) return;
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => { tracks.splice(trackIndex, 1); }));
		if (this.effects.trackIndex > trackIndex) this.effects.trackIndex--;
		this.render();
	}

	private _toggleMute(trackIndex: number): void {
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => { tracks[trackIndex].muted = !tracks[trackIndex].muted; }));
	}

	private _openFilePicker(trackIndex: number): void {
		this._fileTargetTrack = trackIndex;
		this._fileInput.value = "";
		this._fileInput.click();
	}

	private _whenFilesChosen = (): void => {
		const files: File[] = this._fileInput.files != null ? Array.from(this._fileInput.files) : [];
		// O botão 📂 coloca o áudio no começo do compasso selecionado.
		this._addFiles(files, this._fileTargetTrack, this._doc.bar * this._partsPerBar());
	}

	// Guarda os arquivos neste aparelho, decodifica e cria um clipe para cada um, um depois do outro.
	private async _addFiles(files: File[], trackIndex: number, startParts: number): Promise<void> {
		const audioFiles: File[] = files.filter(isAudioFile);
		if (audioFiles.length == 0) return;
		const newClips: AudioClip[] = [];
		let start: number = startParts;
		for (const file of audioFiles) {
			try {
				const bytes: ArrayBuffer = await file.arrayBuffer();
				const source: string = await storeLocalSample(file.name, bytes);
				const data: AudioSourceData = await decodeAndSetAudioSource(source, bytes);
				const clip: AudioClip = new AudioClip();
				clip.source = source;
				clip.start = start;
				clip.length = data.duration;
				newClips.push(clip);
				start = this._snap(start + data.duration / this._secondsPerPart(), false);
			} catch (error) {
				alert("Couldn't open \"" + file.name + "\" as audio:\n" + error);
			}
		}
		if (newClips.length == 0) return;
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => {
			while (tracks.length <= trackIndex) tracks.push(new AudioTrack());
			for (const clip of newClips) tracks[trackIndex].clips.push(clip);
		}));
		this._doc.notifier.notifyWatchers(); // fora de um clique, a tela não se atualiza sozinha
	}

	// Converte a posição do mouse (na página) para parts, considerando a rolagem.
	private _partsAtClientX(clientX: number): number {
		const rect: DOMRect = this._lanes.getBoundingClientRect();
		return (clientX - rect.left) / this._pixelsPerPart();
	}

	private _trackAtClientY(clientY: number, trackCount: number): number {
		const rect: DOMRect = this._lanes.getBoundingClientRect();
		return Math.max(0, Math.min(trackCount - 1, Math.floor((clientY - rect.top) / AudioTrackEditor._laneHeight)));
	}

	// Compassos necessários para caber todos os clipes (0 se não há clipes).
	private _barsForClips(): number {
		let endParts: number = 0;
		for (const track of this._doc.song.audioTracks) {
			for (const clip of track.clips) endParts = Math.max(endParts, clip.start + clip.length / this._secondsPerPart());
		}
		// A folga evita pedir um compasso a mais por causa de arredondamento.
		return Math.ceil(endParts / this._partsPerBar() - 0.001);
	}

	private _contentBars(): number {
		return Math.max(this._doc.song.barCount, this._barsForClips());
	}

	private _fitBarWidth(): number {
		return Math.max(1, this._scroll.clientWidth) / this._contentBars();
	}

	private _fit = (): void => {
		this._sameSize = false;
		this._barWidth = this._fitBarWidth();
		this._scroll.scrollLeft = 0;
		this.render();
	}

	// Muda o zoom sem tirar do lugar o ponto que está em anchorX (pixels a partir da esquerda da tela).
	private _zoom(factor: number, anchorX?: number): void {
		if (this._gesture != null || this._barWidth <= 0) return;
		if (anchorX == undefined) {
			// Pelos botões: aproxima na linha da música, se ela estiver à vista; senão, no meio da tela.
			const playheadX: number = this._doc.synth.playhead * this._barWidth - this._scroll.scrollLeft;
			anchorX = playheadX >= 0 && playheadX <= this._scroll.clientWidth ? playheadX : this._scroll.clientWidth / 2;
		}
		this._sameSize = false;
		const anchorBar: number = (this._scroll.scrollLeft + anchorX) / this._barWidth;
		const smallest: number = Math.min(30, this._fitBarWidth());
		const biggest: number = AudioTrackEditor._maxBeatWidth * this._doc.song.beatsPerBar;
		this._barWidth = Math.max(smallest, Math.min(biggest, this._barWidth * factor));
		this.render();
		this._scroll.scrollLeft = anchorBar * this._barWidth - anchorX;
		this._drawVisible();
	}

	private _whenWheel = (event: WheelEvent): void => {
		if (event.ctrlKey || event.metaKey) {
			event.preventDefault(); // senão o navegador dá zoom na página inteira
			this._zoom(Math.pow(1.0015, -event.deltaY), event.clientX - this._scroll.getBoundingClientRect().left);
		} else if (event.shiftKey && event.deltaX == 0) {
			event.preventDefault();
			this._scroll.scrollLeft += event.deltaY;
		}
	}

	private _extendSong = (): void => {
		const song = this._doc.song;
		const bars: number = Math.min(Config.barCountMax, this._barsForClips());
		if (bars <= song.barCount) return;
		// Se o loop pegava a música inteira, continua pegando a música inteira.
		const loopedWholeSong: boolean = song.loopStart == 0 && song.loopLength == song.barCount;
		const group: ChangeGroup = new ChangeGroup();
		group.append(new ChangeBarCount(this._doc, bars, false));
		if (loopedWholeSong) group.append(new ChangeLoop(this._doc, song.loopStart, song.loopLength, 0, bars));
		this._doc.record(group);
	}

	private _whenRulerPressed = (event: MouseEvent): void => {
		if (event.button != 0) return;
		event.preventDefault();
		const position: number = this._partsAtClientX(event.clientX) / this._partsPerBar();
		if (position < 0 || position >= this._doc.song.barCount) return;
		const bar: number = Math.floor(position);
		if (this._doc.synth.playing) {
			this._doc.synth.playhead = position;
		} else {
			// Parada, a música sempre começa no início do compasso selecionado.
			this._doc.selection.setChannelBar(this._doc.channel, bar);
			this._doc.synth.goToBar(bar);
		}
	}

	private _whenFileDraggedOver = (event: DragEvent): void => {
		if (event.dataTransfer != null && Array.from(event.dataTransfer.types).indexOf("Files") != -1) {
			event.preventDefault();
			event.stopPropagation();
			event.dataTransfer.dropEffect = "copy";
		}
	}

	// O clipe começa onde o arquivo foi solto. Abaixo da última faixa, cria uma faixa nova.
	private _whenFileDropped = (event: DragEvent): void => {
		const files: File[] = event.dataTransfer != null ? Array.from(event.dataTransfer.files) : [];
		if (files.filter(isAudioFile).length == 0) return;
		event.preventDefault();
		event.stopPropagation();
		const trackCount: number = Math.min(audioTrackCountMax, this._doc.song.audioTracks.length + 1);
		this._addFiles(files, this._trackAtClientY(event.clientY, trackCount), this._snap(this._partsAtClientX(event.clientX), event.shiftKey));
	}

	// Enquanto a tela está aberta: move a linha da música e, com Auto Follow, vira a página junto.
	private _animate = (): void => {
		if (!this._visible) return;
		window.requestAnimationFrame(this._animate);
		const playhead: number = this._doc.synth.playhead;
		if (playhead == this._lastPlayhead) return;
		this._lastPlayhead = playhead;
		const x: number = playhead * this._barWidth;
		this._playhead.style.transform = "translateX(" + (x - 1) + "px)";
		if (this._doc.synth.playing && this._doc.prefs.autoFollow && this._gesture == null) {
			const width: number = this._scroll.clientWidth;
			if (x < this._scroll.scrollLeft || x > this._scroll.scrollLeft + width * 0.95) {
				this._scroll.scrollLeft = x - width * 0.05;
			}
		}
	}

	// ---- Gestos do mouse ----

	private _setTool(tool: "move" | "cut" | "erase"): void {
		this._tool = tool;
		this._moveToolButton.classList.toggle("active", tool == "move");
		this._cutButton.classList.toggle("active", tool == "cut");
		this._eraseToolButton.classList.toggle("active", tool == "erase");
		this._scroll.classList.toggle("audioCutTool", tool != "move");
	}

	// Botões e alças maiores, e a barra Move / Cut / Delete. Liga no primeiro toque ou em aparelhos de toque.
	private _setTouchMode(): void {
		if (this._touchMode) return;
		this._touchMode = true;
		AudioTrackEditor._laneHeight = 112;
		AudioTrackEditor._clipTop = 32;
		this.container.classList.add("audioTouch");
		this.controls.classList.add("audioTouch");
		this._renderedKey = "";
	}

	private _whenTouched = (event: TouchEvent): void => {
		this._lastTouchTime = performance.now();
		if (!this._touchMode) {
			this._setTouchMode();
			this.render();
		}
		const target: Element = event.target as Element;
		if (event.touches.length == 2) {
			this._cancelGesture();
			event.preventDefault();
			this._pinch = AudioTrackEditor._pinchOf(event);
		} else if (event.touches.length == 1) {
			if (this._gesture != null || target.closest("button, .audioRuler") != null || target == this._scroll) return;
			const clip: AudioClip | null = this._clipOfElement(target);
			// No Move, o dedo só mexe no clipe já selecionado: nos outros lugares ele rola a tela, e um toque
			// rápido vira um clique comum, que seleciona.
			if (this._tool == "move" && (clip == null || this._selection.indexOf(clip) == -1)) return;
			event.preventDefault();
			this._whenPressed(AudioTrackEditor._mouseOfTouch(event, target, this._tool == "erase" ? 2 : 0));
		} else {
			return;
		}
		// O clipe é redesenhado durante o gesto, e os avisos do toque só chegam ao elemento onde ele começou.
		target.addEventListener("touchmove", this._whenTouchMoved as EventListener, { passive: false });
		target.addEventListener("touchend", this._whenTouchEnded as EventListener);
		target.addEventListener("touchcancel", this._whenTouchEnded as EventListener);
	}

	private _whenTouchMoved = (event: TouchEvent): void => {
		this._lastTouchTime = performance.now();
		if (this._pinch != null) {
			event.preventDefault();
			if (event.touches.length < 2) return;
			const pinch = AudioTrackEditor._pinchOf(event);
			this._zoom(pinch.distance / this._pinch.distance, pinch.centerX - this._scroll.getBoundingClientRect().left);
			this._scroll.scrollLeft -= pinch.centerX - this._pinch.centerX;
			this._scroll.scrollTop -= pinch.centerY - this._pinch.centerY;
			this._pinch = pinch;
		} else if (this._gesture != null) {
			event.preventDefault();
			this._updateGesture(AudioTrackEditor._mouseOfTouch(event, event.target as Element, 0));
		}
	}

	private _whenTouchEnded = (event: TouchEvent): void => {
		this._lastTouchTime = performance.now();
		if (event.touches.length == 0) {
			const target: EventTarget = event.currentTarget!;
			target.removeEventListener("touchmove", this._whenTouchMoved as EventListener);
			target.removeEventListener("touchend", this._whenTouchEnded as EventListener);
			target.removeEventListener("touchcancel", this._whenTouchEnded as EventListener);
			this._pinch = null;
		}
		if (this._gesture == null) return;
		if (event.type == "touchcancel") this._cancelGesture();
		else this._finishGesture();
	}

	private static _pinchOf(event: TouchEvent): { distance: number, centerX: number, centerY: number } {
		const a: Touch = event.touches[0];
		const b: Touch = event.touches[1];
		return {
			// Só a distância na horizontal importa: o zoom é só para os lados. O mínimo evita saltos.
			distance: Math.max(30, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
			centerX: (a.clientX + b.clientX) / 2, centerY: (a.clientY + b.clientY) / 2,
		};
	}

	private static _mouseOfTouch(event: TouchEvent, target: Element, buttonIndex: number): MouseEvent {
		const touch: Touch = event.touches[0];
		return <any>{
			target: target, button: buttonIndex, clientX: touch.clientX, clientY: touch.clientY,
			shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => { },
		};
	}

	// A faixa em que se mexeu por último é a que aparece no painel de efeitos.
	private _selectTrack(trackIndex: number): void {
		if (this.effects.trackIndex == trackIndex) return;
		this.effects.trackIndex = trackIndex;
		this.render();
	}

	private _whenPressed = (event: MouseEvent): void => {
		const target: Element = event.target as Element;
		const lane: Element | null = target.closest(".audioTrackLane");
		const trackIndex: number = lane == null ? -1 : Array.from(this._lanes.children).indexOf(lane);
		if (this._gesture != null || target.closest(event.button == 0 ? "button, .audioRuler" : ".audioRuler") != null) return;
		// Clicar na barra de rolagem não é um gesto.
		if (target == this._scroll) return;
		const clip: AudioClip | null = this._clipOfElement(target);
		if (trackIndex != -1) this._selectTrack(trackIndex); // depois de achar o clipe: redesenha a tela
		let mode: GestureMode;
		if (event.button == 2) {
			mode = event.shiftKey ? "cut" : "erase";
		} else if (event.button == 0) {
			const handle: string | null = target.getAttribute("data-handle");
			if (this._tool == "cut") mode = "cut";
			else if (this._tool == "erase") mode = "erase";
			else if (event.ctrlKey || event.metaKey) mode = "select";
			else if (clip == null) {
				this._select([]);
				return;
			}
			else if (handle != null) mode = handle as GestureMode;
			else if (event.altKey) mode = "slip";
			else mode = event.shiftKey ? "copy" : "move";
		} else {
			return;
		}
		event.preventDefault();

		const tracks: AudioTrack[] = this._doc.song.audioTracks;
		const values: Map<AudioClip, AudioClip> = new Map();
		for (const track of tracks) for (const other of track.clips) values.set(other, other.clone());
		const rect: DOMRect = this._content.getBoundingClientRect();
		const x: number = event.clientX - rect.left;
		const y: number = event.clientY - rect.top;
		this._gesture = {
			mode: mode, clip: clip, tracks: tracks, values: values,
			before: tracks.map((track) => track.clips.slice()),
			beforeJson: JSON.stringify(audioTracksToJsonObject(tracks)),
			targets: clip == null ? [] : this._selection.indexOf(clip) != -1 ? this._selection.slice() : [clip],
			copies: [], erased: new Set(), baseSelection: this._selection.slice(),
			startX: x, startY: y, lastX: x, lastY: y,
			moved: false, shiftReleased: !event.shiftKey, cuts: [],
		};
		this._scroll.style.cursor = gestureCursors[mode];
		this._scroll.classList.add("audioGesture");
		if (mode == "erase" && clip != null) {
			this._gesture.erased.add(clip);
			this.render();
		} else if (mode == "cut") {
			this._updateGesture(event);
		}
	}

	private _clipOfElement(element: Element | null): AudioClip | null {
		const clipElement: Element | null = element == null ? null : element.closest(".audioClip");
		for (const item of this._visibleClips) if (item.element == clipElement) return item.clip;
		return null;
	}

	private _restore(gesture: Gesture): void {
		for (let i: number = 0; i < gesture.tracks.length; i++) {
			if (gesture.before[i] != undefined) gesture.tracks[i].clips.splice(0, gesture.tracks[i].clips.length, ...gesture.before[i]);
		}
		gesture.values.forEach((value: AudioClip, clip: AudioClip) => { Object.assign(clip, value); });
	}

	private _endGesture(): void {
		this._gesture = null;
		this._gestureEndTime = performance.now();
		this._scroll.style.cursor = "";
		this._scroll.classList.remove("audioGesture");
		while (this._overlay.firstChild) this._overlay.removeChild(this._overlay.firstChild);
	}

	private _cancelGesture(): void {
		const gesture: Gesture | null = this._gesture;
		if (gesture == null) return;
		if (gesture.tracks == this._doc.song.audioTracks) this._restore(gesture);
		this._selection = gesture.baseSelection;
		this._endGesture();
		this.render();
	}

	private _whenMouseMoved = (event: MouseEvent): void => {
		if (this._gesture != null && performance.now() - this._lastTouchTime < 50) return; // o dedo já cuida deste gesto
		if (this._gesture != null) this._updateGesture(event);
	}

	private _updateGesture(event: MouseEvent): void {
		const gesture: Gesture = this._gesture!;
		if (gesture.tracks != this._doc.song.audioTracks || gesture.tracks.length != gesture.before.length) {
			// A música mudou no meio do gesto (ex.: Desfazer pelo teclado): larga sem mexer em nada.
			this._endGesture();
			this.render();
			return;
		}
		const rect: DOMRect = this._content.getBoundingClientRect();
		const x: number = event.clientX - rect.left;
		const y: number = event.clientY - rect.top;
		const dx: number = x - gesture.startX;
		const dy: number = y - gesture.startY;
		if (!gesture.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3 && gesture.mode != "cut") return;
		if (Math.abs(dx) >= 3 || Math.abs(dy) >= 3) gesture.moved = true;
		if (!event.shiftKey) gesture.shiftReleased = true;
		// Shift solta da grade, mas não o Shift que começou a cópia: é preciso soltar e apertar de novo.
		const free: boolean = event.shiftKey && gesture.shiftReleased;

		if (gesture.mode == "erase") {
			this._eraseAlong(gesture, event.clientX - (x - gesture.lastX), event.clientY - (y - gesture.lastY), event.clientX, event.clientY);
		} else if (gesture.mode == "cut") {
			this._previewCuts(gesture, x, y, event.altKey);
		} else if (gesture.mode == "select") {
			this._selectInside(gesture, x, y);
		} else {
			this._restore(gesture);
			this._editClips(gesture, dx, dy, y, free);
		}
		gesture.lastX = x;
		gesture.lastY = y;
		this.render();
	}

	// Move, copia, apara, muda fade ou volume, a partir de como os clipes estavam no começo do gesto.
	private _editClips(gesture: Gesture, dx: number, dy: number, y: number, free: boolean): void {
		const clip: AudioClip = gesture.clip!;
		const tracks: AudioTrack[] = gesture.tracks;
		const secondsPerPart: number = this._secondsPerPart();
		const parts: number = dx / this._pixelsPerPart();
		const seconds: number = parts * secondsPerPart;
		const data: AudioSourceData | null = getAudioSource(clip.source);
		// Sem o arquivo neste aparelho, não dá para saber se sobra som: só deixa encurtar.
		const duration: number = data != null ? data.duration : clip.offset + clip.length;

		switch (gesture.mode) {
			case "move": case "copy": {
				const trackOf = (target: AudioClip): number => gesture.before.findIndex((clips) => clips.indexOf(target) != -1);
				let partsDelta: number = this._snap(clip.start + parts, free) - clip.start;
				// Só para os lados quase nada: não é para grudar um clipe solto na grade ao mudar de faixa.
				if (Math.abs(dx) < 3) partsDelta = 0;
				let trackDelta: number = Math.floor((y - AudioTrackEditor._rulerHeight) / AudioTrackEditor._laneHeight) - trackOf(clip);
				for (const target of gesture.targets) {
					partsDelta = Math.max(partsDelta, -target.start);
					trackDelta = Math.max(-trackOf(target), Math.min(tracks.length - 1 - trackOf(target), trackDelta));
				}
				// Com vários clipes, o limite de um pode ter mudado depois de passar pelos outros.
				for (const target of gesture.targets) trackDelta = Math.max(-trackOf(target), Math.min(tracks.length - 1 - trackOf(target), trackDelta));
				if (gesture.mode == "copy" && gesture.copies.length == 0) gesture.copies = gesture.targets.map((target) => target.clone());
				gesture.targets.forEach((target: AudioClip, index: number) => {
					const from: number = trackOf(target);
					let moving: AudioClip = target;
					if (gesture.mode == "copy") {
						moving = gesture.copies[index];
						tracks[from + trackDelta].clips.push(moving);
					} else if (trackDelta != 0) {
						const clips: AudioClip[] = tracks[from].clips;
						clips.splice(clips.indexOf(target), 1);
						tracks[from + trackDelta].clips.push(target);
					}
					moving.start = target.start + partsDelta;
				});
			} break;
			case "slip":
				slipClip(clip, seconds, duration);
				break;
			case "trimLeft":
				trimLeft(clip, (this._snap(clip.start + parts, free) - clip.start) * secondsPerPart, duration, secondsPerPart);
				break;
			case "trimRight": {
				const end: number = clip.start + clip.length / secondsPerPart;
				trimRight(clip, (this._snap(end + parts, free) - end) * secondsPerPart, duration);
			} break;
			case "fadeIn":
				clip.fadeIn = Math.max(0, Math.min(clip.length - clip.fadeOut, clip.fadeIn + seconds));
				break;
			case "fadeOut":
				clip.fadeOut = Math.max(0, Math.min(clip.length - clip.fadeIn, clip.fadeOut - seconds));
				break;
			case "volume": {
				const volume: number = AudioTrackEditor._volumeAtY(AudioTrackEditor._yOfVolume(clip.volume) + dy);
				clip.volume = Math.abs(volume - 1) < 0.04 ? 1 : Math.round(volume * 100) / 100; // gruda em 100%
			} break;
		}
	}

	private static get _clipHeight(): number {
		return AudioTrackEditor._laneHeight - AudioTrackEditor._clipTop - 2;
	}

	// A linha do volume: 100% fica a 1/4 da altura (longe do meio, onde se pega o clipe); em cima, até 200%.
	private static _yOfVolume(volume: number): number {
		return AudioTrackEditor._clipHeight * (volume <= 1 ? 0.25 + (1 - volume) * 0.65 : 0.25 - (Math.min(2, volume) - 1) * 0.2);
	}

	private static _volumeAtY(y: number): number {
		const position: number = y / AudioTrackEditor._clipHeight;
		return Math.max(0, Math.min(2, position >= 0.25 ? 1 - (position - 0.25) / 0.65 : 1 + (0.25 - position) / 0.2));
	}

	// Marca para apagar tudo o que o mouse tocou entre dois pontos (o mouse pula pixels quando anda rápido).
	private _eraseAlong(gesture: Gesture, fromX: number, fromY: number, toX: number, toY: number): void {
		const steps: number = Math.max(1, Math.ceil(Math.hypot(toX - fromX, toY - fromY) / 4));
		for (let i: number = 0; i <= steps; i++) {
			const clip: AudioClip | null = this._clipOfElement(document.elementFromPoint(fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps));
			if (clip != null) gesture.erased.add(clip);
		}
	}

	// O risco corta cada faixa que ele cruza. Quase deitado, corta só na faixa e no ponto em que o mouse está.
	private _previewCuts(gesture: Gesture, x: number, y: number, free: boolean): void {
		const laneHeight: number = AudioTrackEditor._laneHeight;
		const top: number = AudioTrackEditor._rulerHeight;
		const dy: number = y - gesture.startY;
		const upright: boolean = Math.abs(dy) >= 12;
		gesture.cuts = [];
		while (this._overlay.firstChild) this._overlay.removeChild(this._overlay.firstChild);
		for (let trackIndex: number = 0; trackIndex < gesture.tracks.length; trackIndex++) {
			const laneTop: number = top + trackIndex * laneHeight;
			if (upright) {
				if (Math.max(y, gesture.startY) < laneTop || Math.min(y, gesture.startY) > laneTop + laneHeight) continue;
			} else if (y < laneTop || y >= laneTop + laneHeight) continue;
			const along: number = upright ? Math.max(0, Math.min(1, (laneTop + laneHeight / 2 - gesture.startY) / dy)) : 1;
			const parts: number = this._snap((gesture.startX + (x - gesture.startX) * along) / this._pixelsPerPart(), free);
			gesture.cuts.push({ trackIndex: trackIndex, parts: parts });
			this._overlay.appendChild(div({ class: "audioCutMark", style: `left: ${parts * this._pixelsPerPart()}px; top: ${laneTop + AudioTrackEditor._clipTop}px; height: ${AudioTrackEditor._clipHeight}px;` }));
		}
	}

	private _selectInside(gesture: Gesture, x: number, y: number): void {
		const left: number = Math.min(x, gesture.startX);
		const right: number = Math.max(x, gesture.startX);
		const top: number = Math.min(y, gesture.startY);
		const bottom: number = Math.max(y, gesture.startY);
		while (this._overlay.firstChild) this._overlay.removeChild(this._overlay.firstChild);
		this._overlay.appendChild(div({ class: "audioSelectBox", style: `left: ${left}px; top: ${top}px; width: ${right - left}px; height: ${bottom - top}px;` }));
		this._selection = gesture.baseSelection.slice();
		gesture.tracks.forEach((track: AudioTrack, trackIndex: number) => {
			const clipTop: number = AudioTrackEditor._rulerHeight + trackIndex * AudioTrackEditor._laneHeight + AudioTrackEditor._clipTop;
			if (bottom < clipTop || top > clipTop + AudioTrackEditor._clipHeight) return;
			for (const clip of track.clips) {
				const clipLeft: number = clip.start * this._pixelsPerPart();
				const clipRight: number = clipLeft + clip.length / this._secondsPerPart() * this._pixelsPerPart();
				if (clipRight >= left && clipLeft <= right && this._selection.indexOf(clip) == -1) this._selection.push(clip);
			}
		});
	}

	private _whenMouseReleased = (event: MouseEvent): void => {
		this._finishGesture();
	}

	private _finishGesture(): void {
		const gesture: Gesture | null = this._gesture;
		if (gesture == null) return;
		if (gesture.tracks != this._doc.song.audioTracks || gesture.tracks.length != gesture.before.length) {
			this._endGesture();
			this.render();
			return;
		}
		const clip: AudioClip | null = gesture.clip;
		const secondsPerPart: number = this._secondsPerPart();
		if (gesture.mode == "erase") {
			for (const track of gesture.tracks) track.clips.splice(0, track.clips.length, ...track.clips.filter((other) => !gesture.erased.has(other)));
		} else if (gesture.mode == "cut") {
			for (const cut of gesture.cuts) {
				const clips: AudioClip[] = gesture.tracks[cut.trackIndex].clips;
				for (const other of clips.slice()) {
					const right: AudioClip | null = splitClip(other, cut.parts, secondsPerPart);
					if (right != null) clips.splice(clips.indexOf(other) + 1, 0, right);
				}
			}
			this._selection = [];
		} else if (gesture.mode == "select") {
			if (!gesture.moved && clip != null) {
				// Ctrl + clique põe ou tira um clipe da seleção.
				this._selection = this._selection.indexOf(clip) == -1 ? this._selection.concat(clip) : this._selection.filter((other) => other != clip);
			}
		} else if (gesture.mode == "copy" && gesture.moved) {
			this._selection = gesture.copies;
		} else if (clip != null && (!gesture.moved || this._selection.indexOf(clip) == -1)) {
			this._selection = [clip];
		}
		this._endGesture();
		if (JSON.stringify(audioTracksToJsonObject(gesture.tracks)) != gesture.beforeJson) {
			// Os clipes já estão no estado final: só falta virar um passo do Desfazer.
			this._doc.record(new ChangeAudioTracks(this._doc, () => { }));
		}
		this.render();
	}

	// ---- Seleção e a barra de baixo ----

	private _select(clips: AudioClip[]): void {
		this._selection = clips;
		this.render();
	}

	private _whenKeyPressed = (event: KeyboardEvent): void => {
		if (!this._visible || this._doc.prompt != null) return;
		const target: Element | null = event.target instanceof Element ? event.target : null;
		if (target != null && target.closest("input, textarea, select") != null) return;
		if (event.key == "Escape" && (this._gesture != null || this._selection.length > 0)) {
			if (this._gesture != null) this._cancelGesture();
			else this._select([]);
		} else if ((event.key == "Delete" || event.key == "Backspace") && this._selection.length > 0 && this._gesture == null) {
			this._deleteClips();
		} else {
			return;
		}
		// Sem isto, o Backspace também apagaria o compasso selecionado.
		event.preventDefault();
		event.stopPropagation();
	}

	private _deleteClips = (): void => {
		const selected: AudioClip[] = this._selection;
		this._selection = [];
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => {
			for (const track of tracks) track.clips.splice(0, track.clips.length, ...track.clips.filter((clip) => selected.indexOf(clip) == -1));
		}));
	}

	private _toggleMuteClips = (): void => {
		const mute: boolean = this._selection.some((clip) => !clip.muted);
		this._doc.record(new ChangeAudioTracks(this._doc, () => { for (const clip of this._selection) clip.muted = mute; }));
	}

	// Todos já normalizados: volta ao som original.
	private _normalizeClips = (): void => {
		const clips: AudioClip[] = this._selection;
		if (clips.every((clip) => clip.gain != 1)) {
			this._doc.record(new ChangeAudioTracks(this._doc, () => { for (const clip of clips) clip.gain = 1; }));
			return;
		}
		if (clips.some((clip) => getAudioSource(clip.source) == null)) {
			alert("Some of these clips' audio isn't on this device, so they can't be normalized.");
			return;
		}
		this._doc.record(new ChangeAudioTracks(this._doc, () => {
			for (const clip of clips) {
				const peak: number = peakOfClip(clip, getAudioSource(clip.source)!);
				if (peak > 0) clip.gain = Math.min(clipGainMax, Math.round(0.95 / peak * 10000) / 10000);
			}
		}));
	}

	// No celular não há Shift + arrastar: a cópia nasce logo depois dos clipes selecionados.
	private _duplicateClips = (): void => {
		const secondsPerPart: number = this._secondsPerPart();
		const start: number = Math.min(...this._selection.map((clip) => clip.start));
		const end: number = Math.max(...this._selection.map((clip) => clip.start + clip.length / secondsPerPart));
		const step: number = this._snapParts();
		const distance: number = Math.max(step, Math.ceil((end - start) / step - 0.001) * step);
		const selected: AudioClip[] = this._selection;
		const copies: AudioClip[] = [];
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => {
			for (const track of tracks) {
				for (const clip of track.clips.filter((other) => selected.indexOf(other) != -1)) {
					const copy: AudioClip = clip.clone();
					copy.start += distance;
					track.clips.push(copy);
					copies.push(copy);
				}
			}
		}));
		this._select(copies);
	}

	// O clipe, como está (aparado, com volume e fades), vira um sample para tocar no piano.
	private _useAsSample = async (): Promise<void> => {
		const clip: AudioClip | undefined = this._selection[0];
		if (clip == undefined || this._joining) return;
		const data: AudioSourceData | null = getAudioSource(clip.source);
		if (data == null) {
			alert("This clip's audio isn't on this device.");
			return;
		}
		this._joining = true;
		try {
			const audible: AudioClip = clip.clone();
			audible.muted = false;
			const result = renderClips([audible], this._secondsPerPart(), data.sampleRate);
			const name: string = audioSourceName(clip.source).replace(/\.[^.]*$/, "") + " " + Date.now().toString(36) + ".wav";
			await addLocalAudioFilesAndReload(this._doc, [new File([result.wav], name, { type: "audio/wav" })]);
		} catch (error) {
			alert("Couldn't turn the clip into a sample:\n" + error);
		} finally {
			this._joining = false;
		}
	}

	private _reverseClips = (): void => {
		this._doc.record(new ChangeAudioTracks(this._doc, () => { for (const clip of this._selection) clip.reverse = !clip.reverse; }));
	}

	// Junta os clipes selecionados num áudio novo, guardado neste aparelho. Os mutados ficam como estão.
	private _joinClips = async (): Promise<void> => {
		const clips: AudioClip[] = this._selection.filter((clip) => !clip.muted);
		if (this._joining || clips.length < 2) return;
		if (clips.some((clip) => getAudioSource(clip.source) == null)) {
			alert("Some of these clips' audio isn't on this device, so they can't be joined.");
			return;
		}
		this._joining = true;
		try {
			const sampleRate: number = Math.max(...clips.map((clip) => getAudioSource(clip.source)!.sampleRate));
			const result = renderClips(clips, this._secondsPerPart(), sampleRate);
			// O horário no nome evita que dois áudios juntados do mesmo tamanho virem o mesmo arquivo.
			const source: string = await storeLocalSample("Joined " + Date.now().toString(36) + ".wav", result.wav);
			const data: AudioSourceData = await decodeAndSetAudioSource(source, result.wav);
			const tracks: AudioTrack[] = this._doc.song.audioTracks;
			const trackIndex: number = tracks.findIndex((track) => track.clips.some((clip) => clips.indexOf(clip) != -1));
			// Se a música mudou enquanto guardava, não mexe em nada.
			if (!clips.every((clip) => tracks.some((track) => track.clips.indexOf(clip) != -1))) return;
			const joined: AudioClip = new AudioClip();
			joined.source = source;
			joined.start = result.start;
			joined.length = data.duration;
			joined.volume = result.volume;
			this._selection = [joined];
			this._doc.record(new ChangeAudioTracks(this._doc, () => {
				for (const track of tracks) track.clips.splice(0, track.clips.length, ...track.clips.filter((clip) => clips.indexOf(clip) == -1));
				tracks[trackIndex].clips.push(joined);
			}));
			this._doc.notifier.notifyWatchers(); // fora de um clique, a tela não se atualiza sozinha
		} catch (error) {
			alert("Couldn't join the clips:\n" + error);
		} finally {
			this._joining = false;
		}
	}

	// ---- Gravar o microfone ----

	// Ajuste da pessoa em milissegundos (positivo = voz mais tarde), somado ao atraso que o navegador informa.
	private static _getTiming(): number {
		const timing: number = Number(window.localStorage.getItem("viberboxMicTiming"));
		return isFinite(timing) ? Math.max(-500, Math.min(500, timing)) : 0;
	}

	private static _isRecording(clip: AudioClip): boolean {
		return audioSourceName(clip.source).indexOf(recordingNamePrefix) == 0;
	}

	private _changeTiming(change: number): void {
		const clip: AudioClip | undefined = this._selection[0];
		if (clip == undefined) return;
		window.localStorage.setItem("viberboxMicTiming", String(AudioTrackEditor._getTiming() + change));
		const data: AudioSourceData | null = getAudioSource(clip.source);
		if (data != null) this._doc.record(new ChangeAudioTracks(this._doc, () => slipClip(clip, change / 1000, data.duration)));
		this.render();
		this._renderSelectionBar();
	}

	private async _startRecording(trackIndex: number): Promise<void> {
		if (this._recordState != "off") return;
		this._recordState = "opening";
		const synth = this._doc.synth;
		if (synth.playing) this._doc.performance.pause();
		const recorder: MicRecorder = new MicRecorder(synth);
		this._recorder = recorder;
		this._recordStatus.textContent = "Opening the microphone...";
		this._updateRecordingScreen();
		try {
			await recorder.open();
		} catch (error) {
			if (this._recorder != recorder) return; // já tinha cancelado
			this._endRecording();
			alert((error as Error).message);
			return;
		}
		if (this._recorder != recorder) { // cancelou enquanto o navegador perguntava
			recorder.close();
			return;
		}
		this._recordState = "recording";
		this._recordTrackIndex = trackIndex;
		this._recordTrack = this._doc.song.audioTracks[trackIndex];
		if (synth.playing) this._doc.performance.pause();
		// Grava em linha reta até o fim da música, sem voltar no loop.
		this._savedLoop = [synth.loopRepeatCount, synth.loopBarStart, synth.loopBarEnd];
		synth.loopRepeatCount = 0;
		synth.loopBarStart = -1;
		synth.loopBarEnd = -1;
		synth.snapToBar();
		this._recordBar0 = Math.floor(synth.playhead);
		this._doc.performance.play();
		synth.countInMetronome = true; // 1 compasso de cliques antes de começar
		this._recordTimer = window.setInterval(this._whileRecording, 60);
		this._updateRecordingScreen();
		this._doc.notifier.changed();
		this._doc.notifier.notifyWatchers();
	}

	private _whileRecording = (): void => {
		const recorder: MicRecorder | null = this._recorder;
		if (recorder == null || this._recordState != "recording") return;
		if (!this._doc.synth.playing) { // apertou Pause ou Espaço, ou a música acabou
			this._stopRecording(true);
			return;
		}
		const seconds: number = Math.floor(recorder.songSeconds);
		this._recordStatus.textContent = recorder.countingIn ? "● Get ready..." : "● " + Math.floor(seconds / 60) + ":" + ("0" + seconds % 60).slice(-2);
		this._recordLevel.style.width = Math.min(100, Math.round(Math.sqrt(recorder.level) * 100)) + "%";
		this._recordLevel.style.background = recorder.level >= 0.98 ? "#f44" : "";
		if (!recorder.countingIn) {
			this._recordRegion.style.display = "";
			this._recordRegion.style.left = (this._recordBar0 * this._barWidth) + "px";
			this._recordRegion.style.width = Math.max(0, (this._doc.synth.playhead - this._recordBar0) * this._barWidth) + "px";
			this._recordRegion.style.top = (AudioTrackEditor._rulerHeight + this._recordTrackIndex * AudioTrackEditor._laneHeight + AudioTrackEditor._clipTop) + "px";
			this._recordRegion.style.height = AudioTrackEditor._clipHeight + "px";
		}
	}

	private async _stopRecording(keep: boolean): Promise<void> {
		const recorder: MicRecorder | null = this._recorder;
		if (recorder == null || this._recordState == "saving") return;
		if (this._recordState == "opening") { // ainda nem tinha começado
			this._endRecording();
			return;
		}
		this._recordState = "saving";
		this._recordStatus.textContent = keep ? "Saving..." : "";
		window.clearInterval(this._recordTimer);
		const synth = this._doc.synth;
		this._doc.performance.pause();
		[synth.loopRepeatCount, synth.loopBarStart, synth.loopBarEnd] = this._savedLoop;
		// Volta para onde a gravação começou: um Play já toca o que foi gravado.
		const bar: number = Math.min(this._recordBar0, this._doc.song.barCount - 1);
		this._doc.selection.setChannelBar(this._doc.channel, bar);
		synth.goToBar(bar);
		try {
			if (!keep) {
				recorder.close();
				return;
			}
			const recording: MicRecording | null = await recorder.finish();
			if (recording == null) return; // parou ainda na contagem
			if (recording.peak == 0) {
				alert("The microphone only recorded silence. Check that the right microphone is chosen and not muted.");
				return;
			}
			await this._addRecording(recording);
		} catch (error) {
			alert("Couldn't save the recording:\n" + error);
		} finally {
			this._endRecording();
			this._doc.notifier.changed();
			this._doc.notifier.notifyWatchers();
		}
	}

	private async _addRecording(recording: MicRecording): Promise<void> {
		const now: Date = new Date();
		const two = (value: number): string => ("0" + value).slice(-2);
		const name: string = recordingNamePrefix + now.getFullYear() + "-" + two(now.getMonth() + 1) + "-" + two(now.getDate()) + " " + two(now.getHours()) + "." + two(now.getMinutes()) + "." + two(now.getSeconds()) + ".wav";
		const wav: ArrayBuffer = encodeWav([recording.samples], recording.sampleRate);
		let source: string;
		try {
			source = await storeLocalSample(name, wav);
		} catch (error) {
			// Sem espaço no aparelho, por exemplo: entrega o arquivo, para a gravação não se perder.
			const link: HTMLAnchorElement = document.createElement("a");
			link.href = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
			link.download = name;
			link.click();
			throw new Error("There may be no space left on this device. The recording was downloaded as a file instead. (" + error + ")");
		}
		const data: AudioSourceData = await decodeAndSetAudioSource(source, wav);
		const clip: AudioClip = new AudioClip();
		clip.source = source;
		clip.start = this._recordBar0 * this._partsPerBar();
		// O arquivo guarda também a contagem, escondida antes do clipe: sobra som para ajustar ou aparar.
		clip.offset = Math.max(0, recording.songStart - AudioTrackEditor._getTiming() / 1000);
		clip.length = Math.min(recording.songSeconds, data.duration - clip.offset);
		if (clip.length <= 0.05) return;
		this._selection = [clip];
		this._doc.record(new ChangeAudioTracks(this._doc, (tracks: AudioTrack[]) => {
			let trackIndex: number = this._recordTrack != null ? tracks.indexOf(this._recordTrack) : -1;
			if (trackIndex == -1) trackIndex = Math.min(this._recordTrackIndex, tracks.length); // a faixa foi apagada ou refeita
			if (tracks[trackIndex] == undefined) tracks.push(new AudioTrack());
			tracks[Math.min(trackIndex, tracks.length - 1)].clips.push(clip);
		}));
	}

	private _endRecording(): void {
		this._recordState = "off";
		this._recorder = null;
		this._recordTrack = null;
		window.clearInterval(this._recordTimer);
		this._recordRegion.style.display = "none";
		this._updateRecordingScreen();
	}

	private _updateRecordingScreen(): void {
		const active: boolean = this._recordState != "off";
		this._recordBar.style.display = active ? "" : "none";
		this._recordLevel.style.width = "0";
		this.container.classList.toggle("audioRecording", active);
		this._renderSelectionBar();
		if (this.onRecordingChanged != null) this.onRecordingChanged(active);
	}

	private _renderSelectionBar(): void {
		const count: number = this._recordState != "off" ? 0 : this._selection.length;
		this._selectionBar.style.display = count > 0 ? "" : "none";
		if (count == 0) return;
		const only: AudioClip = this._selection[0];
		this._selectionLabel.textContent = count == 1 ? "Vol " + Math.round(only.volume * 100) + "%" : count + " clips";
		this._muteClipsButton.textContent = this._selection.some((clip) => !clip.muted) ? "Mute" : "Unmute";
		this._reverseButton.classList.toggle("active", this._selection.every((clip) => clip.reverse));
		this._normalizeButton.classList.toggle("active", this._selection.every((clip) => clip.gain != 1));
		this._sampleButton.style.display = count == 1 ? "" : "none";
		this._timingGroup.style.display = count == 1 && AudioTrackEditor._isRecording(only) ? "" : "none";
		this._timingLabel.textContent = AudioTrackEditor._getTiming() + " ms";
		this._joinButton.style.display = this._selection.filter((clip) => !clip.muted).length >= 2 ? "" : "none";
	}

	private _getPeaks(data: AudioSourceData): Float32Array {
		let peaks: Float32Array | undefined = this._peaks.get(data);
		if (peaks == undefined) {
			const blocks: number = Math.ceil(data.left.length / 256);
			peaks = new Float32Array(blocks * 2);
			for (let block: number = 0; block < blocks; block++) {
				let low: number = 0;
				let high: number = 0;
				const end: number = Math.min(data.left.length, (block + 1) * 256);
				for (let i: number = block * 256; i < end; i++) {
					const value: number = (data.left[i] + data.right[i]) * 0.5;
					if (value < low) low = value;
					if (value > high) high = value;
				}
				peaks[block * 2] = low;
				peaks[block * 2 + 1] = high;
			}
			this._peaks.set(data, peaks);
		}
		return peaks;
	}

	private _requestDraw = (): void => {
		if (this._drawRequested) return;
		this._drawRequested = true;
		window.requestAnimationFrame(() => {
			this._drawRequested = false;
			this._drawVisible();
		});
	}

	// Desenha só o que aparece na tela: a régua e o pedaço visível de cada onda. Assim o zoom pode ser
	// grande sem criar imagens gigantes.
	private _drawVisible(): void {
		if (!this._visible || this._barWidth <= 0) return;
		const viewLeft: number = this._scroll.scrollLeft;
		const viewWidth: number = this._scroll.clientWidth;
		this._drawRuler(viewLeft, viewWidth);

		for (const item of this._visibleClips) {
			const from: number = Math.max(0, Math.floor(viewLeft - item.left));
			const to: number = Math.min(Math.ceil(item.width), Math.ceil(viewLeft + viewWidth - item.left));
			const data: AudioSourceData | null = getAudioSource(item.clip.source);
			if (data == null || to <= from) {
				item.picture.style.display = "none";
				item.drawn = "";
				continue;
			}
			const key: string = from + "|" + to;
			if (item.drawn == key) continue;
			item.drawn = key;
			this._drawWave(item.picture, item.clip, data, from, to, item.width);
		}
	}

	private _drawWave(picture: HTMLCanvasElement, clip: AudioClip, data: AudioSourceData, from: number, to: number, clipWidth: number): void {
		const height: number = AudioTrackEditor._clipHeight - 2; // sem as bordas
		picture.width = to - from;
		picture.height = height;
		picture.style.display = "";
		picture.style.left = from + "px";
		const context: CanvasRenderingContext2D | null = picture.getContext("2d");
		if (context == null) return;
		context.fillStyle = "rgba(255, 255, 255, 0.75)";
		const samplesPerPixel: number = clip.length * data.sampleRate / clipWidth;
		const firstSample: number = clip.offset * data.sampleRate;
		const middle: number = height / 2;
		const fadeInWidth: number = clip.fadeIn / clip.length * clipWidth;
		const fadeOutWidth: number = clip.fadeOut / clip.length * clipWidth;
		const peaks: Float32Array | null = samplesPerPixel >= 512 ? this._getPeaks(data) : null;
		for (let x: number = from; x < to; x++) {
			const column: number = clip.reverse ? clipWidth - 1 - x : x;
			const start: number = Math.max(0, Math.floor(firstSample + column * samplesPerPixel));
			const end: number = Math.min(data.left.length, Math.floor(firstSample + (column + 1) * samplesPerPixel) + 1);
			let low: number = 0;
			let high: number = 0;
			if (peaks != null) {
				for (let block: number = start >> 8; block << 8 < end; block++) {
					if (peaks[block * 2] < low) low = peaks[block * 2];
					if (peaks[block * 2 + 1] > high) high = peaks[block * 2 + 1];
				}
			} else {
				for (let i: number = start; i < end; i++) {
					const value: number = (data.left[i] + data.right[i]) * 0.5;
					if (value < low) low = value;
					if (value > high) high = value;
				}
			}
			// A onda já aparece com o volume e os fades do clipe.
			const gain: number = clip.volume * clip.gain * Math.min(1, fadeInWidth > 0 ? x / fadeInWidth : 1, fadeOutWidth > 0 ? (clipWidth - x) / fadeOutWidth : 1);
			low *= gain;
			high *= gain;
			context.fillRect(x - from, middle - high * middle, 1, Math.max(1, (high - low) * middle));
		}
		// Escurece o canto que o fade tira.
		context.fillStyle = "rgba(0, 0, 0, 0.45)";
		context.beginPath();
		if (fadeInWidth > 0) {
			context.moveTo(-from, 0); context.lineTo(fadeInWidth - from, 0); context.lineTo(-from, height);
		}
		if (fadeOutWidth > 0) {
			context.moveTo(clipWidth - from, 0); context.lineTo(clipWidth - fadeOutWidth - from, 0); context.lineTo(clipWidth - from, height);
		}
		context.fill();
	}

	private _drawRuler(viewLeft: number, viewWidth: number): void {
		const height: number = AudioTrackEditor._rulerHeight;
		if (this._ruler.width != viewWidth) this._ruler.width = viewWidth;
		if (this._ruler.height != height) this._ruler.height = height;
		const context: CanvasRenderingContext2D | null = this._ruler.getContext("2d");
		if (context == null) return;
		context.clearRect(0, 0, viewWidth, height);
		// Um quadradinho por compasso, como nos canais de baixo. Com pouco zoom, um para cada 2, 4, 8...
		let every: number = 1;
		while (every * this._barWidth < 22) every *= 2;
		const barCount: number = this._doc.song.barCount;
		const lastBar: number = Math.min(this._contentBars() - 1, Math.ceil((viewLeft + viewWidth) / this._barWidth));
		const boxColor: string = this._color(ColorConfig.uiWidgetBackground);
		const selectedColor: string = this._color(ColorConfig.getChannelColor(this._doc.song, this._doc.channel).primaryNote);
		context.font = "bold 10px sans-serif";
		context.textBaseline = "middle";
		context.textAlign = "center";
		for (let bar: number = Math.floor(viewLeft / this._barWidth / every) * every; bar <= lastBar; bar += every) {
			const x: number = bar * this._barWidth - viewLeft;
			const boxWidth: number = every * this._barWidth;
			const selected: boolean = this._doc.bar >= bar && this._doc.bar < bar + every;
			context.globalAlpha = bar < barCount ? 1 : 0.4;
			context.fillStyle = selected ? selectedColor : boxColor;
			context.fillRect(x + 1, 1, boxWidth - 2, height - 3);
			context.fillStyle = selected ? this._color(ColorConfig.invertedText) : this._color(bar % 4 == 0 ? ColorConfig.primaryText : ColorConfig.secondaryText);
			// Com muito zoom o quadradinho é largo: o número fica no começo dele, para não sumir ao rolar.
			context.fillText(String(bar + 1), x + Math.min(boxWidth / 2, 20), height / 2);
		}
		context.globalAlpha = 1;
	}

	// O canvas não entende "var(--cor)": busca a cor de verdade do tema.
	private _color(color: string): string {
		const match: RegExpExecArray | null = /var\((--[^,)]+)/.exec(color);
		return match == null ? color : getComputedStyle(this.container).getPropertyValue(match[1]).trim();
	}

	public render(): void {
		if (!this._visible) return;
		this.effects.trackIndex = Math.max(0, Math.min(this._doc.song.audioTracks.length - 1, this.effects.trackIndex));
		this.effects.render();
		this._align();
		const viewWidth: number = this._scroll.clientWidth;
		if (viewWidth <= 0) return;
		const song = this._doc.song;
		if (this._sameSize) this._barWidth = this._doc.getBarWidth();
		this._sameSizeButton.classList.toggle("active", this._sameSize);
		const barWidth: number = this._barWidth;
		// Tira da seleção o que não existe mais (apagado, desfeito...).
		const allClips: AudioClip[] = [];
		for (const track of song.audioTracks) allClips.push(...track.clips);
		this._selection = this._selection.filter((clip) => allClips.indexOf(clip) != -1);
		this._renderSelectionBar();
		const erased: Set<AudioClip> | null = this._gesture != null ? this._gesture.erased : null;
		const marks: string = allClips.map((clip) => erased != null && erased.has(clip) ? "e" : this._selection.indexOf(clip) != -1 ? "s" : "-").join("");
		const statuses: string = song.audioTracks.map((track) => track.clips.map((clip) => getAudioSourceStatus(clip.source)).join(",")).join(";");
		const key: string = JSON.stringify(song.audioTracks) + "|" + [barWidth, viewWidth, song.barCount, song.tempo, song.beatsPerBar, this.effects.trackIndex, song.audioTracks.map((track) => track.hasEffects)].join("|") + "|" + statuses + "|" + marks;
		if (key == this._renderedKey) {
			this._drawVisible();
			return;
		}
		this._renderedKey = key;
		this._lastPlayhead = -1;

		const laneHeight: number = AudioTrackEditor._laneHeight;
		const clipHeight: number = AudioTrackEditor._clipHeight;
		const width: number = Math.max(viewWidth, Math.ceil(this._contentBars() * barWidth - 0.001));
		const beatWidth: number = barWidth / song.beatsPerBar;
		const pixelsPerPart: number = this._pixelsPerPart();
		const secondsPerPart: number = this._secondsPerPart();
		const trackCount: number = song.audioTracks.length;

		this._content.style.width = width + "px";
		this._addTrackButton.style.display = trackCount >= audioTrackCountMax ? "none" : "";
		this._hint.style.display = trackCount == 0 ? "" : "none";
		this._songEnd.style.left = (song.barCount * barWidth) + "px";
		const barsForClips: number = Math.min(Config.barCountMax, this._barsForClips());
		this._extendButton.style.display = barsForClips > song.barCount ? "" : "none";
		this._extendButton.textContent = "⇥ Extend song to " + barsForClips + " bars";
		this._extendButton.title = "The audio is longer than the song. What goes past the end isn't played or exported.";

		// Linhas dos compassos e, quando cabem, das batidas.
		const barLines: string = `linear-gradient(to right, ${ColorConfig.uiWidgetBackground} 1px, transparent 1px)`;
		const beatLines: string = "linear-gradient(to right, rgba(255,255,255,0.08) 1px, transparent 1px)";
		const showBars: boolean = barWidth >= 4;
		const showBeats: boolean = beatWidth >= 6;
		const grid: string = !showBars ? "" : showBeats
			? `background-image: ${barLines}, ${beatLines}; background-size: ${barWidth}px 100%, ${beatWidth}px 100%;`
			: `background-image: ${barLines}; background-size: ${barWidth}px 100%;`;

		while (this._lanes.firstChild) this._lanes.removeChild(this._lanes.firstChild);
		this._lanes.style.height = (laneHeight * trackCount) + "px";
		this._visibleClips = [];

		for (let trackIndex: number = 0; trackIndex < trackCount; trackIndex++) {
			const track: AudioTrack = song.audioTracks[trackIndex];
			const lane: HTMLDivElement = div({ class: "audioTrackLane", style: `top: ${trackIndex * laneHeight}px; height: ${laneHeight}px; width: ${width}px; ${grid}` + (track.muted ? " opacity: 0.45;" : "") });

			for (const clip of track.clips) {
				const left: number = clip.start * pixelsPerPart;
				const clipWidth: number = Math.max(4, clip.length / secondsPerPart * pixelsPerPart);
				const status: AudioSourceStatus | undefined = getAudioSourceStatus(clip.source);
				const missing: boolean = status == AudioSourceStatus.missing || status == AudioSourceStatus.error;
				const name: string = audioSourceName(clip.source);
				const picture: HTMLCanvasElement = canvas({ style: "position: absolute; top: 0; pointer-events: none; display: none;" });
				const element: HTMLDivElement = div({ class: "audioClip" + (missing ? " audioClipMissing" : "") + (clip.muted ? " audioClipMuted" : "") +
					(this._selection.indexOf(clip) != -1 ? " audioClipSelected" : "") + (erased != null && erased.has(clip) ? " audioClipErased" : ""),
					title: name + (missing ? " (not on this device: open the song's .zip to bring it)" : "") + "\nDrag: move  •  Shift+drag: copy  •  Alt+drag: slide the sound inside\nEdges: trim  •  Top corners: fade  •  Line: volume\nRight-click: delete  •  Shift+right-drag: cut  •  Ctrl+drag: select",
					style: `left: ${left}px; width: ${clipWidth}px; top: ${AudioTrackEditor._clipTop}px; height: ${clipHeight}px;` },
					picture,
					span({ class: "audioClipName" }, (missing ? "⚠ " : status == AudioSourceStatus.loading ? "… " : "") + (clip.reverse ? "◀ " : "") + name),
				);
				// Alças: só aparecem quando cabem, para sobrar onde pegar o clipe.
				if (clipWidth >= (this._touchMode ? 60 : 34)) {
					const pixelsPerSecond: number = pixelsPerPart / secondsPerPart;
					const changingVolume: boolean = this._gesture != null && this._gesture.mode == "volume" && this._gesture.clip == clip;
					element.appendChild(div({ class: "audioVolumeLine", "data-handle": "volume", title: "Volume: " + Math.round(clip.volume * 100) + "%", style: `top: ${AudioTrackEditor._yOfVolume(clip.volume) - 4}px;` },
						changingVolume ? span({ class: "audioVolumeValue" }, Math.round(clip.volume * 100) + "%") : ""));
					element.appendChild(div({ class: "audioFadeHandle", "data-handle": "fadeIn", title: "Fade in", style: `left: ${Math.min(clipWidth - 22, clip.fadeIn * pixelsPerSecond)}px;` }));
					element.appendChild(div({ class: "audioFadeHandle", "data-handle": "fadeOut", title: "Fade out", style: `right: ${Math.min(clipWidth - 22, clip.fadeOut * pixelsPerSecond)}px;` }));
				}
				if (clipWidth >= 14) {
					element.appendChild(div({ class: "audioTrimHandle", "data-handle": "trimLeft", style: "left: 0;" }));
					element.appendChild(div({ class: "audioTrimHandle", "data-handle": "trimRight", style: "right: 0;" }));
				}
				lane.appendChild(element);
				this._visibleClips.push({ clip: clip, left: left, width: clipWidth, picture: picture, element: element, drawn: "" });
			}

			// Etiqueta da faixa: fica presa na esquerda ao rolar para os lados.
			const muteButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: track.muted ? "Unmute this track" : "Mute this track" }, track.muted ? "🔇" : "🔊");
			const fileButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Add an audio file at the selected bar (or drag files onto the track)" }, "📂");
			const deleteButton: HTMLButtonElement = button({ class: "audioTrackButton", type: "button", title: "Delete this audio track" }, "✕");
			const recordButton: HTMLButtonElement = button({ class: "audioTrackButton audioRecordButton", type: "button", title: "Record the microphone on this track, from the selected bar (use headphones, so the song isn't recorded too)" }, "●");
			const effectsButton: HTMLButtonElement = button({ class: "audioTrackButton" + (track.hasEffects ? " active" : ""), type: "button", title: "Volume, EQ and effects of this track" }, "FX");
			effectsButton.addEventListener("click", () => {
				this._selectTrack(trackIndex);
				// Nas telas estreitas o painel fica mais embaixo.
				this.effects.container.scrollIntoView({ block: "nearest", behavior: "smooth" });
			});
			recordButton.addEventListener("click", () => this._startRecording(trackIndex));
			muteButton.addEventListener("click", () => this._toggleMute(trackIndex));
			fileButton.addEventListener("click", () => this._openFilePicker(trackIndex));
			deleteButton.addEventListener("click", () => this._deleteTrack(trackIndex));
			lane.appendChild(div({ class: "audioTrackLabel" + (trackIndex == this.effects.trackIndex ? " audioTrackSelected" : "") }, span({ style: "margin: 0 3px;" }, "A" + (trackIndex + 1)), recordButton, muteButton, effectsButton, fileButton, deleteButton));
			this._lanes.appendChild(lane);
		}
		this._drawVisible();
	}
}
