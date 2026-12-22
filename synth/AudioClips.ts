// ViberBox (faixas de áudio): clipes de som livres na linha do tempo, como a Playlist do FL Studio.
//
// - Cada faixa tem clipes. Um clipe aponta para um arquivo de áudio ("local:..." guardado neste aparelho,
//   ou um endereço da internet) e diz onde começa na música (em "parts", a unidade da grade:
//   Config.partsPerBeat por batida), de que ponto do arquivo começa a tocar e por quantos segundos.
// - O começo do clipe fica preso à grade (em batidas), mas a duração é em segundos: mudar o BPM muda
//   onde o clipe começa, mas não estica a voz (como no FL).
// - O link da música guarda só esta lista (texto). O som fica no aparelho (IndexedDB) e viaja no .zip.

import { Config } from "./SynthConfig";
import { createEffectsRack, rackHasEffects, rackToJsonObject, rackFromJsonObject } from "./AudioTrackEffects";
import { Instrument } from "./synth";
import { isLocalSampleUrl, loadLocalSample, localSampleNameOf } from "./LocalSamples";

export class AudioClip {
	public source: string = "";     // endereço do arquivo de áudio
	public start: number = 0;       // onde começa na música, em parts
	public offset: number = 0;      // de que ponto do arquivo começa a tocar, em segundos
	public length: number = 0;      // por quanto tempo toca, em segundos
	public volume: number = 1;      // multiplicador (1 = igual ao arquivo)
	public gain: number = 1;        // multiplicador do Normalize, separado do volume que a pessoa ajusta
	public fadeIn: number = 0;      // segundos
	public fadeOut: number = 0;     // segundos
	public muted: boolean = false;
	public reverse: boolean = false;

	public clone(): AudioClip {
		const copy: AudioClip = new AudioClip();
		copy.source = this.source; copy.start = this.start; copy.offset = this.offset; copy.length = this.length;
		copy.volume = this.volume; copy.gain = this.gain; copy.fadeIn = this.fadeIn; copy.fadeOut = this.fadeOut;
		copy.muted = this.muted; copy.reverse = this.reverse;
		return copy;
	}
}

export class AudioTrack {
	public name: string = "";
	public volume: number = 1;      // multiplicador da faixa inteira
	public muted: boolean = false;
	public readonly clips: AudioClip[] = [];
	private _rack: Instrument | null = null;

	// Os efeitos da faixa. Criados só quando alguém mexe neles.
	public get rack(): Instrument {
		if (this._rack == null) this._rack = createEffectsRack();
		return this._rack;
	}
	public get hasEffects(): boolean {
		return this._rack != null && rackHasEffects(this._rack);
	}
	public setRack(rack: Instrument | null): void {
		this._rack = rack;
	}
}

export const clipGainMax: number = 40;

export const audioTrackCountMax: number = 8;

function round4(value: number): number {
	return Math.round(value * 10000) / 10000;
}

// Os tempos dos clipes precisam de mais casas: com 4, dois pedaços cortados perderiam até 4 amostras na emenda.
function round7(value: number): number {
	return Math.round(value * 10000000) / 10000000;
}

// Folga (em segundos, bem menor que uma amostra) para que, por arredondamento, um pedaço não acabe uma
// amostra antes de o seguinte começar: isso soaria como um estalinho na emenda.
const edgeTolerance: number = 0.000001;

// Lista de faixas -> objeto pequeno para o link e o JSON. Os endereços ficam numa tabela à parte,
// porque os pedaços de um clipe cortado apontam todos para o mesmo arquivo.
export function audioTracksToJsonObject(tracks: AudioTrack[]): any {
	const sources: string[] = [];
	const trackObjects: any[] = [];
	for (const track of tracks) {
		const clipObjects: any[] = [];
		for (const clip of track.clips) {
			let sourceIndex: number = sources.indexOf(clip.source);
			if (sourceIndex == -1) {
				sourceIndex = sources.length;
				sources.push(clip.source);
			}
			const clipObject: any = { s: sourceIndex, t: round7(clip.start), o: round7(clip.offset), l: round7(clip.length) };
			if (clip.volume != 1) clipObject.v = round4(clip.volume);
			if (clip.gain != 1) clipObject.g = round4(clip.gain);
			if (clip.fadeIn > 0) clipObject.fi = round4(clip.fadeIn);
			if (clip.fadeOut > 0) clipObject.fo = round4(clip.fadeOut);
			if (clip.muted) clipObject.m = 1;
			if (clip.reverse) clipObject.r = 1;
			clipObjects.push(clipObject);
		}
		const trackObject: any = { c: clipObjects };
		if (track.name != "") trackObject.n = track.name;
		if (track.volume != 1) trackObject.v = round4(track.volume);
		if (track.muted) trackObject.m = 1;
		if (track.hasEffects) trackObject.fx = rackToJsonObject(track.rack);
		trackObjects.push(trackObject);
	}
	return { src: sources, tr: trackObjects };
}

export function audioTracksFromJsonObject(object: any): AudioTrack[] {
	const tracks: AudioTrack[] = [];
	if (object == null || typeof object != "object" || !Array.isArray(object.tr)) return tracks;
	const sources: any[] = Array.isArray(object.src) ? object.src : [];
	for (const trackObject of object.tr.slice(0, audioTrackCountMax)) {
		if (trackObject == null || typeof trackObject != "object") continue;
		const track: AudioTrack = new AudioTrack();
		if (typeof trackObject.n == "string") track.name = trackObject.n;
		if (typeof trackObject.v == "number" && isFinite(trackObject.v)) track.volume = Math.max(0, Math.min(4, trackObject.v));
		track.muted = trackObject.m == 1;
		track.setRack(rackFromJsonObject(trackObject.fx));
		if (Array.isArray(trackObject.c)) {
			for (const clipObject of trackObject.c) {
				if (clipObject == null || typeof clipObject != "object") continue;
				const source: any = sources[clipObject.s | 0];
				if (typeof source != "string") continue;
				const clip: AudioClip = new AudioClip();
				clip.source = source;
				clip.start = Math.max(0, +clipObject.t || 0);
				clip.offset = Math.max(0, +clipObject.o || 0);
				clip.length = Math.max(0, +clipObject.l || 0);
				if (typeof clipObject.v == "number" && isFinite(clipObject.v)) clip.volume = Math.max(0, Math.min(4, clipObject.v));
				if (typeof clipObject.g == "number" && isFinite(clipObject.g)) clip.gain = Math.max(0, Math.min(clipGainMax, clipObject.g));
				clip.fadeIn = Math.max(0, +clipObject.fi || 0);
				clip.fadeOut = Math.max(0, +clipObject.fo || 0);
				clip.muted = clipObject.m == 1;
				clip.reverse = clipObject.r == 1;
				if (clip.length > 0) track.clips.push(clip);
			}
		}
		tracks.push(track);
	}
	return tracks;
}

// No link: o texto do objeto acima, codificado como endereço (igual ao nome da música).
export function audioTracksToLinkText(tracks: AudioTrack[]): string {
	return encodeURIComponent(JSON.stringify(audioTracksToJsonObject(tracks)));
}

export function audioTracksFromLinkText(text: string): AudioTrack[] {
	try {
		return audioTracksFromJsonObject(JSON.parse(decodeURIComponent(text)));
	} catch (error) {
		console.warn("Could not read the audio tracks of this song.", error);
		return [];
	}
}

// Todos os endereços de áudio usados pelas faixas (para carregar, empacotar no .zip etc.).
export function audioSourcesOf(tracks: AudioTrack[]): string[] {
	const sources: string[] = [];
	for (const track of tracks) for (const clip of track.clips) if (sources.indexOf(clip.source) == -1) sources.push(clip.source);
	return sources;
}

// Nome curto do arquivo, para mostrar no clipe.
export function audioSourceName(source: string): string {
	if (isLocalSampleUrl(source)) return localSampleNameOf(source);
	const lastSlash: number = source.lastIndexOf("/");
	try {
		return decodeURIComponent(source.slice(lastSlash + 1));
	} catch (error) {
		return source.slice(lastSlash + 1);
	}
}

// ---------------------------------------------------------------------------------------------
// Carregar o áudio: cada endereço é lido e decodificado uma vez só, e fica guardado aqui.

export interface AudioSourceData {
	left: Float32Array;
	right: Float32Array;
	sampleRate: number;
	duration: number; // segundos
}

export const enum AudioSourceStatus { loading, loaded, missing, error }

const sourceData: { [source: string]: AudioSourceData } = {};
const sourceStatus: { [source: string]: AudioSourceStatus } = {};
const sourcePromises: { [source: string]: Promise<void> } = {};

// Avisa a tela quando um áudio termina de carregar (para desenhar a onda).
export const audioSourceEvents: EventTarget = new EventTarget();

let decodingContext: OfflineAudioContext | null = null;

function decodeAudio(data: ArrayBuffer): Promise<AudioBuffer> {
	if (decodingContext == null) decodingContext = new OfflineAudioContext(1, 1, 44100);
	const context: OfflineAudioContext = decodingContext;
	return new Promise((resolve, reject) => {
		// O jeito antigo (com funções) funciona em todos os navegadores, inclusive Safari antigo.
		context.decodeAudioData(data, resolve, reject);
	});
}

export function getAudioSourceStatus(source: string): AudioSourceStatus | undefined {
	return sourceStatus[source];
}

export function getAudioSource(source: string): AudioSourceData | null {
	return sourceData[source] != undefined ? sourceData[source] : null;
}

// Guarda direto um áudio já decodificado (ex.: arquivo que a pessoa acabou de arrastar).
export function setAudioSource(source: string, buffer: AudioBuffer): AudioSourceData {
	const left: Float32Array = buffer.getChannelData(0).slice();
	const right: Float32Array = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : left;
	const data: AudioSourceData = { left: left, right: right, sampleRate: buffer.sampleRate, duration: buffer.duration };
	sourceData[source] = data;
	sourceStatus[source] = AudioSourceStatus.loaded;
	sourcePromises[source] = Promise.resolve();
	audioSourceEvents.dispatchEvent(new Event("change"));
	return data;
}

export async function decodeAndSetAudioSource(source: string, bytes: ArrayBuffer): Promise<AudioSourceData> {
	// decodeAudioData "consome" o ArrayBuffer em alguns navegadores, então decodifica uma cópia.
	return setAudioSource(source, await decodeAudio(bytes.slice(0)));
}

// Começa a carregar (se ainda não começou) e devolve uma promessa que termina quando acabar.
export function loadAudioSource(source: string): Promise<void> {
	if (sourcePromises[source] != undefined) return sourcePromises[source];
	sourceStatus[source] = AudioSourceStatus.loading;
	const promise: Promise<void> = (async () => {
		try {
			let bytes: ArrayBuffer | null;
			if (isLocalSampleUrl(source)) {
				bytes = await loadLocalSample(source);
			} else {
				const response: Response = await fetch(source);
				bytes = response.ok ? await response.arrayBuffer() : null;
			}
			if (bytes == null) {
				sourceStatus[source] = AudioSourceStatus.missing;
			} else {
				await decodeAndSetAudioSource(source, bytes);
			}
		} catch (error) {
			console.warn("Could not load audio " + source, error);
			sourceStatus[source] = AudioSourceStatus.error;
		}
		audioSourceEvents.dispatchEvent(new Event("change"));
	})();
	sourcePromises[source] = promise;
	return promise;
}

// Esquece um endereço que falhou, para tentar de novo (ex.: depois de importar o .zip).
export function forgetAudioSource(source: string): void {
	if (sourceStatus[source] == AudioSourceStatus.loaded) return;
	delete sourceStatus[source];
	delete sourcePromises[source];
}

export function loadAudioSourcesOf(tracks: AudioTrack[]): Promise<void> {
	return Promise.all(audioSourcesOf(tracks).map(loadAudioSource)).then(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// Tocar: o Synth chama mixAudioClips a cada pedacinho de som (um "run", que nunca passa de um tick).

interface AudioVoice {
	clip: AudioClip;
	track: AudioTrack;
	start: number; // onde o clipe começava quando esta voz nasceu
	time: number; // segundos desde o começo do clipe
}

export class AudioClipPlayer {
	private _voices: AudioVoice[] = [];
	private _finished: AudioVoice[] = [];
	private _lastEndParts: number = -1;

	// Para tudo (a música parou ou pulou para outro lugar).
	public reset(): void {
		this._voices.length = 0;
		this._finished.length = 0;
		this._lastEndParts = -1;
	}

	// buses: para onde vai o som das faixas com efeitos (null = direto para a saída). masterGain só vale para as diretas.
	// startParts: posição da música no começo deste pedaço; partsPerSample: quanto a música anda por amostra.
	public mix(tracks: AudioTrack[], outputL: Float32Array, outputR: Float32Array, bufferIndex: number, runLength: number, startParts: number, partsPerSample: number, samplesPerSecond: number, onlyTrack: number = -1, buses: ({ left: Float32Array, right: Float32Array } | null)[] = [], masterGain: number = 1): void {
		if (tracks.length == 0) {
			this._lastEndParts = -1;
			return;
		}
		const endParts: number = startParts + runLength * partsPerSample;
		// Se a música não continuou de onde parou (pulo, loop, começou a tocar), recomeça os clipes.
		if (this._lastEndParts < 0 || Math.abs(startParts - this._lastEndParts) > 0.05) {
			this._voices.length = 0;
			this._finished.length = 0;
		}
		this._lastEndParts = endParts;

		const secondsPerPart: number = 1.0 / (partsPerSample * samplesPerSecond);
		const secondsPerSample: number = 1.0 / samplesPerSecond;

		// Edição com a música tocando: esquece os clipes que foram apagados, mutados, movidos ou trocados de
		// faixa. Se ainda devem tocar, recomeçam logo abaixo já no lugar certo.
		const stillValid = (voice: AudioVoice): boolean => voice.start == voice.clip.start && !voice.clip.muted && !voice.track.muted
			&& tracks.indexOf(voice.track) != -1 && voice.track.clips.indexOf(voice.clip) != -1;
		this._voices = this._voices.filter(stillValid);
		this._finished = this._finished.filter((voice) => stillValid(voice) && voice.time >= voice.clip.length - edgeTolerance);

		// Clipes que começam (ou já estão no meio) neste pedaço.
		for (let trackIndex: number = 0; trackIndex < tracks.length; trackIndex++) {
			const track: AudioTrack = tracks[trackIndex];
			if (track.muted || (onlyTrack != -1 && onlyTrack != trackIndex)) continue;
			for (const clip of track.clips) {
				if (clip.muted || clip.length <= 0) continue;
				const clipEndParts: number = clip.start + clip.length / secondsPerPart;
				if (clip.start >= endParts || clipEndParts <= startParts) continue;
				let playing: boolean = false;
				for (const voice of this._finished) if (voice.clip == clip) { playing = true; break; }
				for (const voice of this._voices) if (voice.clip == clip) { playing = true; break; }
				if (playing) continue;
				// time negativo = o clipe começa um pouco depois do começo deste pedaço.
				this._voices.push({ clip: clip, track: track, start: clip.start, time: (startParts - clip.start) * secondsPerPart });
			}
		}

		const runEnd: number = bufferIndex + runLength;
		for (let voiceIndex: number = 0; voiceIndex < this._voices.length; voiceIndex++) {
			const voice: AudioVoice = this._voices[voiceIndex];
			const clip: AudioClip = voice.clip;
			const data: AudioSourceData | null = getAudioSource(clip.source);
			if (data != null) {
				const bus: { left: Float32Array, right: Float32Array } | null | undefined = buses[tracks.indexOf(voice.track)];
				const targetL: Float32Array = bus != null ? bus.left : outputL;
				const targetR: Float32Array = bus != null ? bus.right : outputR;
				let time: number = voice.time;
				const left: Float32Array = data.left;
				const right: Float32Array = data.right;
				const lastIndex: number = left.length - 1;
				const rate: number = data.sampleRate;
				const gain: number = clip.volume * clip.gain * voice.track.volume * Config.audioClipGain * (bus != null ? 1 : masterGain);
				const fadeIn: number = Math.min(clip.fadeIn, clip.length);
				const fadeOut: number = Math.min(clip.fadeOut, clip.length);
				for (let i: number = bufferIndex; i < runEnd; i++, time += secondsPerSample) {
					if (time < -edgeTolerance) continue;
					if (time >= clip.length - edgeTolerance) break;
					const sourceTime: number = clip.reverse ? clip.offset + clip.length - time : clip.offset + time;
					const position: number = sourceTime * rate;
					const index: number = position | 0;
					if (index < 0 || index >= lastIndex) continue;
					const ratio: number = position - index;
					let amplitude: number = gain;
					if (fadeIn > 0 && time < fadeIn) amplitude *= Math.max(0, time) / fadeIn;
					if (clip.length - time < fadeOut) amplitude *= (clip.length - time) / fadeOut;
					targetL[i] += (left[index] + (left[index + 1] - left[index]) * ratio) * amplitude;
					targetR[i] += (right[index] + (right[index + 1] - right[index]) * ratio) * amplitude;
				}
			}
			voice.time += runLength * secondsPerSample;
			if (voice.time >= clip.length - edgeTolerance) {
				this._finished.push(voice);
				this._voices.splice(voiceIndex, 1);
				voiceIndex--;
			}
		}
	}
}
