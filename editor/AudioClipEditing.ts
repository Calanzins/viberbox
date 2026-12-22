// ViberBox (faixas de áudio): as contas de editar clipes, separadas da tela para ficarem fáceis de conferir.

import { Config } from "../synth/SynthConfig";
import { AudioClip, AudioTrack, AudioClipPlayer, AudioSourceData } from "../synth/AudioClips";

export const minimumClipSeconds: number = 0.02;

// Depois de mudar o tamanho, os fades não podem ser maiores que o clipe.
function limitFades(clip: AudioClip): void {
	clip.fadeIn = Math.min(clip.fadeIn, clip.length);
	clip.fadeOut = Math.min(clip.fadeOut, clip.length - clip.fadeIn);
}

// Corta o clipe em dois no ponto atParts da música. O original vira o pedaço da esquerda; devolve o da
// direita, ou null se o ponto não está dentro do clipe. Nenhum som se perde: os dois usam o mesmo arquivo.
export function splitClip(clip: AudioClip, atParts: number, secondsPerPart: number): AudioClip | null {
	const time: number = (atParts - clip.start) * secondsPerPart;
	if (time < minimumClipSeconds || time > clip.length - minimumClipSeconds) return null;
	const right: AudioClip = clip.clone();
	right.start = atParts;
	right.length = clip.length - time;
	right.fadeIn = 0;
	// Ao contrário, o começo do clipe toca o fim do pedaço do arquivo.
	if (clip.reverse) clip.offset += right.length;
	else right.offset += time;
	clip.length = time;
	clip.fadeOut = 0;
	limitFades(clip);
	limitFades(right);
	return right;
}

// Puxa a borda esquerda. seconds > 0 encurta; < 0 mostra de volta o som escondido, se houver.
export function trimLeft(clip: AudioClip, seconds: number, sourceDuration: number, secondsPerPart: number): void {
	const hidden: number = Math.max(0, clip.reverse ? sourceDuration - clip.offset - clip.length : clip.offset);
	seconds = Math.max(-hidden, -clip.start * secondsPerPart, Math.min(clip.length - minimumClipSeconds, seconds));
	clip.start = Math.max(0, clip.start + seconds / secondsPerPart);
	clip.length -= seconds;
	if (!clip.reverse) clip.offset = Math.max(0, clip.offset + seconds);
	limitFades(clip);
}

// Puxa a borda direita. seconds > 0 aumenta (até acabar o arquivo); < 0 encurta.
export function trimRight(clip: AudioClip, seconds: number, sourceDuration: number): void {
	const hidden: number = Math.max(0, clip.reverse ? clip.offset : sourceDuration - clip.offset - clip.length);
	seconds = Math.min(hidden, Math.max(minimumClipSeconds - clip.length, seconds));
	clip.length += seconds;
	if (clip.reverse) clip.offset = Math.max(0, clip.offset - seconds);
	limitFades(clip);
}

// Desliza o som por dentro do clipe, que fica no mesmo lugar e do mesmo tamanho.
export function slipClip(clip: AudioClip, seconds: number, sourceDuration: number): void {
	const offset: number = clip.offset + (clip.reverse ? seconds : -seconds);
	clip.offset = Math.max(0, Math.min(Math.max(0, sourceDuration - clip.length), offset));
}

// O ponto mais alto do pedaço do arquivo que o clipe usa (sem contar volume e fades).
export function peakOfClip(clip: AudioClip, data: AudioSourceData): number {
	const start: number = Math.max(0, Math.floor(clip.offset * data.sampleRate));
	const end: number = Math.min(data.left.length, Math.ceil((clip.offset + clip.length) * data.sampleRate));
	let peak: number = 0;
	for (let i: number = start; i < end; i++) peak = Math.max(peak, Math.abs(data.left[i]), Math.abs(data.right[i]));
	return peak;
}

// Monta um arquivo WAV de 16 bits.
export function encodeWav(channels: Float32Array[], sampleRate: number, gain: number = 1): ArrayBuffer {
	const sampleCount: number = channels[0].length;
	const byteCount: number = sampleCount * channels.length * 2;
	const wav: ArrayBuffer = new ArrayBuffer(44 + byteCount);
	const view: DataView = new DataView(wav);
	const text = (position: number, value: string): void => { for (let i: number = 0; i < value.length; i++) view.setUint8(position + i, value.charCodeAt(i)); };
	text(0, "RIFF"); view.setUint32(4, 36 + byteCount, true); text(8, "WAVE");
	text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels.length, true);
	view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels.length * 2, true);
	view.setUint16(32, channels.length * 2, true); view.setUint16(34, 16, true);
	text(36, "data"); view.setUint32(40, byteCount, true);
	let position: number = 44;
	for (let i: number = 0; i < sampleCount; i++) {
		for (const channel of channels) {
			view.setInt16(position, Math.round(Math.max(-1, Math.min(1, channel[i] * gain)) * 32767), true);
			position += 2;
		}
	}
	return wav;
}

// Mistura vários clipes num som só, com o mesmo código que toca a música (volume, fades e reverse incluídos).
// O volume sai igual ao dos clipes; se a soma passar do máximo do WAV, guarda mais baixo e devolve em
// "volume" quanto o clipe novo precisa para soar igual.
export function renderClips(clips: AudioClip[], secondsPerPart: number, sampleRate: number): { wav: ArrayBuffer, start: number, volume: number } {
	let start: number = Infinity;
	let end: number = 0;
	const track: AudioTrack = new AudioTrack();
	for (const clip of clips) {
		start = Math.min(start, clip.start);
		end = Math.max(end, clip.start + clip.length / secondsPerPart);
		track.clips.push(clip.clone());
	}
	const sampleCount: number = Math.max(1, Math.round((end - start) * secondsPerPart * sampleRate));
	const left: Float32Array = new Float32Array(sampleCount);
	const right: Float32Array = new Float32Array(sampleCount);
	new AudioClipPlayer().mix([track], left, right, 0, sampleCount, start, 1 / (secondsPerPart * sampleRate), sampleRate);

	let peak: number = 0;
	let mono: boolean = true;
	for (let i: number = 0; i < sampleCount; i++) {
		left[i] /= Config.audioClipGain;
		right[i] /= Config.audioClipGain;
		peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
		if (left[i] != right[i]) mono = false;
	}
	const volume: number = Math.min(4, Math.max(1, peak));

	return { wav: encodeWav(mono ? [left] : [left, right], sampleRate, 1 / volume), start: start, volume: volume };
}
