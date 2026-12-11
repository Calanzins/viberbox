// ViberBox: leitor de SoundFont (.sf2). Lê a lista de instrumentos ("presets") do arquivo e, de
// cada um, os samples que ele usa, com nota original, afinação fina e pontos de loop. O ViberBox
// toca um sample por instrumento, então cada sample do SF2 vira um instrumento separado.
//
// Como um .sf2 é organizado (resumo):
//   RIFF "sfbk"
//     LIST "sdta" -> "smpl": todo o áudio, em 16 bits, um sample atrás do outro
//     LIST "pdta" -> tabelas:
//       phdr/pbag/pgen: presets e suas "zonas" (cada zona aponta para um instrumento interno)
//       inst/ibag/igen: instrumentos internos e suas zonas (cada zona aponta para um sample)
//       shdr: cabeçalho de cada sample (início, fim, loop, taxa, nota original, correção)

import { Instrument } from "../synth/synth";
import { Config, InstrumentType, KeyMapSegment, keyMapToText } from "../synth/SynthConfig";

export interface SoundFontSample {
	name: string;          // nome do sample no arquivo
	layer: string;         // nome do instrumento interno do SF2 de onde veio (um preset pode ter camadas)
	sampleRate: number;
	rootKey: number;       // nota MIDI em que o sample soa na altura original (com casas decimais)
	fixedPitch: boolean;   // som de altura fixa (bateria): no SF2 toca igual em qualquer tecla
	loops: boolean;
	loopStart: number;     // em frames, contados do começo do sample
	loopEnd: number;
	keyLow: number;        // faixa de notas em que o SF2 usa este sample
	keyHigh: number;
	length: number;        // em frames
	// Envelope de volume do SF2, já em segundos/volume:
	attackSeconds: number;
	decaySeconds: number;
	sustainLevel: number;  // volume durante o sustain (1 = cheio, 0 = some)
	releaseSeconds: number;
	read: () => Float32Array; // áudio mono (stereo vira a média dos dois lados)
}

export interface SoundFontPreset {
	name: string;
	bank: number;
	program: number;
	samples: SoundFontSample[];
}

export interface SoundFontFile {
	presets: SoundFontPreset[];
}

// Números dos "geradores" do SF2 que interessam aqui.
const genStartOffset: number = 0, genEndOffset: number = 1, genLoopStartOffset: number = 2, genLoopEndOffset: number = 3;
const genStartCoarse: number = 4, genEndCoarse: number = 12, genInstrument: number = 41, genKeyRange: number = 43;
const genLoopStartCoarse: number = 45, genLoopEndCoarse: number = 50, genCoarseTune: number = 51, genFineTune: number = 52;
const genAttack: number = 34, genDecay: number = 36, genSustain: number = 37, genRelease: number = 38;
const genSampleId: number = 53, genSampleModes: number = 54, genScaleTuning: number = 56, genRootKey: number = 58;

// Um gerador: o valor com sinal e os dois bytes separados (a faixa de notas usa os bytes).
interface Generator { amount: number; low: number; high: number; }
type Generators = Map<number, Generator>;

interface Chunk { id: string; offset: number; size: number; }

function readChunks(view: DataView, offset: number, end: number): Chunk[] {
	const chunks: Chunk[] = [];
	while (offset + 8 <= end) {
		const id: string = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
		const size: number = view.getUint32(offset + 4, true);
		chunks.push({ id, offset: offset + 8, size });
		offset += 8 + size + (size & 1);
	}
	return chunks;
}

function readName(view: DataView, offset: number): string {
	let text: string = "";
	for (let i: number = 0; i < 20; i++) {
		const code: number = view.getUint8(offset + i);
		if (code == 0) break;
		text += String.fromCharCode(code);
	}
	return text.trim();
}

export function parseSoundFont(buffer: ArrayBuffer): SoundFontFile {
	const view: DataView = new DataView(buffer);
	const tag = (offset: number): string => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
	if (buffer.byteLength < 12 || tag(0) != "RIFF" || tag(8) != "sfbk") throw new Error("This file isn't a SoundFont (.sf2).");

	// As três listas principais: INFO, sdta (áudio) e pdta (tabelas).
	const lists: { [name: string]: Chunk[] } = {};
	for (const chunk of readChunks(view, 12, Math.min(buffer.byteLength, 8 + view.getUint32(4, true)))) {
		if (chunk.id == "LIST") lists[tag(chunk.offset)] = readChunks(view, chunk.offset + 4, chunk.offset + chunk.size);
	}
	const find = (list: string, id: string): Chunk => {
		const chunk: Chunk | undefined = (lists[list] || []).find((c) => c.id == id);
		if (chunk == undefined) throw new Error("This SoundFont is missing the \"" + id + "\" part, so it can't be read.");
		return chunk;
	};
	const version: Chunk | undefined = (lists["INFO"] || []).find((c) => c.id == "ifil");
	if (version != undefined && view.getUint16(version.offset, true) >= 3) throw new Error("This is an SF3 (compressed SoundFont). Only .sf2 files are supported for now.");
	const smpl: Chunk = find("sdta", "smpl");

	// Tabelas de registros de tamanho fixo.
	const records = (id: string, size: number): number[] => {
		const chunk: Chunk = find("pdta", id);
		const offsets: number[] = [];
		for (let o: number = chunk.offset; o + size <= chunk.offset + chunk.size; o += size) offsets.push(o);
		return offsets;
	};
	const readGenerators = (id: string): Generator[] => records(id, 4).map((o) => ({ amount: view.getInt16(o + 2, true), low: view.getUint8(o + 2), high: view.getUint8(o + 3) }));
	const genOperators = (id: string): number[] => records(id, 4).map((o) => view.getUint16(o, true));

	const phdr: number[] = records("phdr", 38);
	const pbag: number[] = records("pbag", 4).map((o) => view.getUint16(o, true));
	const pgen: Generator[] = readGenerators("pgen");
	const pgenOps: number[] = genOperators("pgen");
	const inst: number[] = records("inst", 22);
	const ibag: number[] = records("ibag", 4).map((o) => view.getUint16(o, true));
	const igen: Generator[] = readGenerators("igen");
	const igenOps: number[] = genOperators("igen");
	const shdr: number[] = records("shdr", 46);

	// As zonas de um preset ou instrumento: cada zona é um conjunto de geradores.
	const zonesOf = (firstBag: number, lastBag: number, bags: number[], gens: Generator[], ops: number[]): Generators[] => {
		const zones: Generators[] = [];
		for (let b: number = firstBag; b < lastBag && b + 1 < bags.length; b++) {
			const zone: Generators = new Map();
			for (let g: number = bags[b]; g < bags[b + 1] && g < gens.length; g++) zone.set(ops[g], gens[g]);
			zones.push(zone);
		}
		return zones;
	};
	// A primeira zona sem o gerador "final" (instrumento/sample) é a zona global: vale para as outras.
	const splitGlobal = (zones: Generators[], finalGen: number): { global: Generators, zones: Generators[] } => {
		if (zones.length > 0 && !zones[0].has(finalGen)) return { global: zones[0], zones: zones.slice(1) };
		return { global: new Map(), zones };
	};
	const value = (gen: number, zone: Generators, global: Generators, fallback: number): number => {
		const g: Generator | undefined = zone.get(gen) || global.get(gen);
		return g != undefined ? g.amount : fallback;
	};
	const range = (zone: Generators, global: Generators): [number, number] => {
		const g: Generator | undefined = zone.get(genKeyRange) || global.get(genKeyRange);
		return g != undefined ? [g.low, g.high] : [0, 127];
	};

	// Áudio mono de um trecho do "smpl" (16 bits com sinal).
	const sampleCount: number = Math.floor(smpl.size / 2);
	const readFrames = (start: number, end: number): Float32Array => {
		start = Math.max(0, Math.min(start, sampleCount));
		end = Math.max(start, Math.min(end, sampleCount));
		const out: Float32Array = new Float32Array(end - start);
		for (let i: number = 0; i < out.length; i++) out[i] = view.getInt16(smpl.offset + (start + i) * 2, true) / 32768;
		return out;
	};

	const presets: SoundFontPreset[] = [];
	for (let p: number = 0; p + 1 < phdr.length; p++) {
		const o: number = phdr[p];
		const preset: SoundFontPreset = { name: readName(view, o), program: view.getUint16(o + 20, true), bank: view.getUint16(o + 22, true), samples: [] };
		const presetZones = splitGlobal(zonesOf(view.getUint16(o + 24, true), view.getUint16(phdr[p + 1] + 24, true), pbag, pgen, pgenOps), genInstrument);
		const found: Map<string, SoundFontSample> = new Map();
		for (const pzone of presetZones.zones) {
			const instIndex: number = value(genInstrument, pzone, new Map(), -1);
			if (instIndex < 0 || instIndex + 1 >= inst.length) continue;
			const [pLow, pHigh] = range(pzone, presetZones.global);
			// No nível do preset, a afinação soma com a do instrumento.
			const presetCoarse: number = value(genCoarseTune, pzone, presetZones.global, 0);
			const presetFine: number = value(genFineTune, pzone, presetZones.global, 0);
			// Envelope: no nível do preset os valores também somam com os do instrumento.
			const presetEnv = (gen: number): number => value(gen, pzone, presetZones.global, 0);
			const layerName: string = readName(view, inst[instIndex]);
			const instZones = splitGlobal(zonesOf(view.getUint16(inst[instIndex] + 20, true), view.getUint16(inst[instIndex + 1] + 20, true), ibag, igen, igenOps), genSampleId);
			for (const izone of instZones.zones) {
				const sampleIndex: number = value(genSampleId, izone, new Map(), -1);
				if (sampleIndex < 0 || sampleIndex + 1 >= shdr.length) continue;
				const [iLow, iHigh] = range(izone, instZones.global);
				const keyLow: number = Math.max(pLow, iLow), keyHigh: number = Math.min(pHigh, iHigh);
				if (keyLow > keyHigh) continue;
				const s: number = shdr[sampleIndex];
				const sampleType: number = view.getUint16(s + 44, true);
				if ((sampleType & 0x8000) != 0) continue; // sample de ROM: não tem áudio no arquivo
				const v = (gen: number, fallback: number): number => value(gen, izone, instZones.global, fallback);
				const start: number = view.getUint32(s + 20, true) + v(genStartOffset, 0) + v(genStartCoarse, 0) * 32768;
				const end: number = view.getUint32(s + 24, true) + v(genEndOffset, 0) + v(genEndCoarse, 0) * 32768;
				if (end <= start) continue;
				const loopStart: number = view.getUint32(s + 28, true) + v(genLoopStartOffset, 0) + v(genLoopStartCoarse, 0) * 32768 - start;
				const loopEnd: number = view.getUint32(s + 32, true) + v(genLoopEndOffset, 0) + v(genLoopEndCoarse, 0) * 32768 - start;
				const mode: number = v(genSampleModes, 0) & 3;
				const loops: boolean = (mode == 1 || mode == 3) && loopStart >= 0 && loopEnd > loopStart && loopEnd <= end - start;
				// Nota original: a da zona, senão a do sample (255 = não informada, vale 60).
				const originalPitch: number = view.getUint8(s + 40);
				const pitchCorrection: number = view.getInt8(s + 41);
				let rootKey: number = v(genRootKey, -1);
				if (rootKey < 0 || rootKey > 127) rootKey = originalPitch <= 127 ? originalPitch : 60;
				const fixedPitch: boolean = v(genScaleTuning, 100) == 0;
				if (fixedPitch) {
					// Som fixo (comum em bateria): no ViberBox fica na altura original no Dó central (C4).
					rootKey = 60;
				} else {
					rootKey -= v(genCoarseTune, 0) + presetCoarse + (v(genFineTune, 0) + presetFine + pitchCorrection) / 100;
				}
				// Tempos do SF2 vêm em "timecents": segundos = 2^(valor/1200). -12000 (o padrão) ≈ 1 ms.
				const seconds = (gen: number): number => Math.pow(2, (v(gen, -12000) + presetEnv(gen)) / 1200);
				// Sustain vem em centibéis de atenuação: 0 = volume cheio, 1440 = silêncio.
				const sustainCb: number = Math.max(0, Math.min(1440, v(genSustain, 0) + presetEnv(genSustain)));
				const envelope = {
					attackSeconds: seconds(genAttack),
					decaySeconds: seconds(genDecay),
					sustainLevel: sustainCb <= 0 ? 1 : Math.pow(10, -sustainCb / 200),
					releaseSeconds: seconds(genRelease),
				};
				const sampleRate: number = Math.max(8000, Math.min(96000, view.getUint32(s + 36, true) || 44100));
				// Stereo: o lado esquerdo e o direito são samples ligados; vira a média dos dois.
				const link: number = view.getUint16(s + 42, true);
				const isStereoHalf: boolean = (sampleType == 2 || sampleType == 4) && link + 1 < shdr.length;
				const pairKey: number = isStereoHalf ? Math.min(sampleIndex, link) : sampleIndex;
				const key: string = [pairKey, rootKey.toFixed(3), loops ? loopStart + ":" + loopEnd : "-", start - view.getUint32(s + 20, true), end - view.getUint32(s + 24, true)].join("|");
				const existing: SoundFontSample | undefined = found.get(key);
				if (existing != undefined) {
					existing.keyLow = Math.min(existing.keyLow, keyLow);
					existing.keyHigh = Math.max(existing.keyHigh, keyHigh);
					continue;
				}
				const otherStart: number = isStereoHalf ? view.getUint32(shdr[link] + 20, true) + (start - view.getUint32(s + 20, true)) : 0;
				found.set(key, {
					name: readName(view, s),
					layer: layerName,
					sampleRate, rootKey, loops, fixedPitch,
					loopStart: loops ? loopStart : 0,
					loopEnd: loops ? loopEnd : end - start,
					keyLow, keyHigh,
					length: end - start,
					...envelope,
					read: (): Float32Array => {
						const data: Float32Array = readFrames(start, end);
						if (isStereoHalf) {
							const other: Float32Array = readFrames(otherStart, otherStart + data.length);
							for (let i: number = 0; i < other.length; i++) data[i] = (data[i] + other[i]) * 0.5;
						}
						return data;
					},
				});
			}
		}
		preset.samples = Array.from(found.values()).sort((a, b) => a.keyLow - b.keyLow || a.rootKey - b.rootKey);
		if (preset.samples.length > 0) presets.push(preset);
	}
	presets.sort((a, b) => a.bank - b.bank || a.program - b.program);
	return { presets };
}

const noteNames: string[] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
// Nome da nota MIDI, com 60 = C4 (Dó central).
export function midiNoteName(note: number): string {
	const n: number = Math.round(note);
	return noteNames[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
}

// .wav mono de 16 bits na taxa original do sample.
export function encodeMonoWav(data: Float32Array, sampleRate: number): ArrayBuffer {
	const buffer: ArrayBuffer = new ArrayBuffer(44 + data.length * 2);
	const view: DataView = new DataView(buffer);
	const text = (offset: number, value: string): void => { for (let i: number = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
	text(0, "RIFF"); view.setUint32(4, 36 + data.length * 2, true); text(8, "WAVE");
	text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
	text(36, "data"); view.setUint32(40, data.length * 2, true);
	for (let i: number = 0; i < data.length; i++) view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), true);
	return buffer;
}

// Opções do link do sample: taxa (s), nota original (r) e loop (a/b e modo d: 0 = Loop, 2 = Play Once).
// Com "s" igual à taxa do arquivo o navegador não reamostra, então os pontos de loop ficam exatos.
export function soundFontSampleLink(url: string, sample: SoundFontSample): string {
	const options: string[] = ["s" + sample.sampleRate, "r" + (Math.round(sample.rootKey * 100) / 100)];
	if (sample.loops) options.push("a" + sample.loopStart, "b" + sample.loopEnd, "d0");
	else options.push("d2");
	return "!" + options.join(",") + "!" + url;
}

// O valor mais próximo de uma lista (a música só guarda valores da lista).
function nearest(values: ReadonlyArray<number>, target: number): number {
	let best: number = values[0];
	for (const value of values) if (Math.abs(value - target) < Math.abs(best - target)) best = value;
	return best;
}

// Instrumento chip que toca o sample, no mesmo formato do Copy de instrumento. O envelope de
// volume do SF2 vira os controles do ViberBox, o mais perto possível:
//   ataque  -> Fade In (no ViberBox vai até ~0,18 s)
//   release -> Fade Out (medido em ticks: depende do tempo da música, por isso recebe "tempo")
//   decay + sustain -> envelope "decay" no volume da nota, que cai até o nível do sustain
export function soundFontInstrumentJson(waveName: string, sample: SoundFontSample, tempo: number): any {
	const instrument: Instrument = new Instrument(false, false);
	instrument.setTypeAndReset(InstrumentType.chip, false, false);
	const json: any = instrument.toJsonObject();
	json["wave"] = waveName;
	json["isUsingAdvancedLoopControls"] = true;
	json["chipWaveLoopStart"] = sample.loops ? sample.loopStart : 0;
	json["chipWaveLoopEnd"] = sample.loops ? sample.loopEnd : sample.length;
	json["chipWaveLoopMode"] = sample.loops ? 0 : 2;
	json["chipWavePlayBackwards"] = false;
	json["chipWaveStartOffset"] = 0;
	json["isDrum"] = false;
	json["isMod"] = false;

	if (sample.attackSeconds > 0.005) {
		json["fadeInSeconds"] = Math.min(sample.attackSeconds, 0.18);
	}
	// 48 ticks por batida: segundos -> ticks no tempo atual da música.
	const releaseTicks: number = sample.releaseSeconds * tempo * Config.partsPerBeat * Config.ticksPerPart / 60;
	if (releaseTicks >= 3) {
		json["fadeOutTicks"] = nearest(Config.fadeOutTicks.filter((ticks) => ticks > 0), releaseTicks);
	}
	// O SF2 cai 100 dB no tempo de "decay". Em volume (amplitude) isso é cair pela metade a cada
	// decay/16,6 s, e o envelope "decay" do ViberBox cai pela metade a cada 1/velocidade s.
	if (sample.sustainLevel < 0.95 && sample.decaySeconds > 0.01) {
		const speed: number = nearest(Config.perEnvelopeSpeedIndices.filter((value) => value > 0), 16.61 / sample.decaySeconds);
		const envelopes: any[] = Array.isArray(json["envelopes"]) ? json["envelopes"] : [];
		envelopes.push({
			"target": "noteVolume",
			"envelope": "decay",
			"inverse": false,
			"perEnvelopeSpeed": speed,
			"perEnvelopeLowerBound": Math.round(sample.sustainLevel * 10) / 10,
			"perEnvelopeUpperBound": 1,
			"discrete": false,
		});
		json["envelopes"] = envelopes;
	}
	return json;
}

// ViberBox (mapa de teclas): junta vários samples num áudio só, um pedaço atrás do outro, todos
// do mesmo tamanho (os menores são completados com silêncio) e na mesma taxa (os de outra taxa são
// reamostrados). O synth divide o áudio de volta em pedaços e toca o de cada tecla.
export interface KeyMappedSound {
	data: Float32Array;
	sampleRate: number;
	segmentLength: number;
	keyMap: KeyMapSegment[];
	envelopeSource: SoundFontSample; // de onde vem o envelope (o sample do Dó central)
}

function resample(data: Float32Array, fromRate: number, toRate: number): Float32Array {
	if (fromRate == toRate) return data;
	const ratio: number = fromRate / toRate;
	const out: Float32Array = new Float32Array(Math.max(1, Math.round(data.length / ratio)));
	for (let i: number = 0; i < out.length; i++) {
		const position: number = i * ratio;
		const index: number = Math.floor(position);
		const next: number = Math.min(index + 1, data.length - 1);
		const fraction: number = position - index;
		out[i] = data[index] * (1 - fraction) + data[next] * fraction;
	}
	return out;
}

export function buildKeyMappedSound(samples: SoundFontSample[], envelopeSource: SoundFontSample): KeyMappedSound {
	const sorted: SoundFontSample[] = samples.slice().sort((a, b) => a.keyLow - b.keyLow || a.rootKey - b.rootKey).slice(0, 128);
	const sampleRate: number = Math.max(...sorted.map((sample) => sample.sampleRate));
	const pieces: Float32Array[] = sorted.map((sample) => resample(sample.read(), sample.sampleRate, sampleRate));
	const segmentLength: number = Math.max(...pieces.map((piece) => piece.length));
	const data: Float32Array = new Float32Array(segmentLength * pieces.length);
	pieces.forEach((piece, index) => data.set(piece, index * segmentLength));
	// Som de altura fixa (bateria): soa na altura original na própria tecla dele (o bumbo no C2).
	// O loop de cada sample vai junto, convertido para a taxa do áudio juntado.
	const keyMap: KeyMapSegment[] = sorted.map((sample) => {
		const segment: KeyMapSegment = { low: sample.keyLow, high: sample.keyHigh, root: sample.fixedPitch ? sample.keyLow : Math.round(sample.rootKey * 100) / 100 };
		if (sample.loops) {
			const ratio: number = sampleRate / sample.sampleRate;
			segment.loopStart = Math.round(sample.loopStart * ratio);
			segment.loopEnd = Math.min(segmentLength, Math.round(sample.loopEnd * ratio));
		}
		return segment;
	});
	return { data, sampleRate, segmentLength, keyMap, envelopeSource };
}

// Link do áudio com mapa: a nota original "r" é a do primeiro pedaço; o synth corrige os outros.
// Se algum pedaço tem loop, o instrumento fica em Loop (os pedaços sem loop tocam uma vez mesmo assim).
export function keyMapLoops(sound: KeyMappedSound): boolean {
	return sound.keyMap.some((segment) => segment.loopEnd != undefined);
}

export function keyMappedSampleLink(url: string, sound: KeyMappedSound): string {
	return "!s" + sound.sampleRate + ",r" + sound.keyMap[0].root + ",k" + keyMapToText(sound.keyMap) + ",d" + (keyMapLoops(sound) ? 0 : 2) + "!" + url;
}

export function keyMappedInstrumentJson(waveName: string, sound: KeyMappedSound, tempo: number): any {
	// Usa o envelope do sample do Dó central, com o tamanho de um pedaço. Os pontos de loop de cada
	// pedaço estão no mapa; aqui só fica o modo (Loop se algum pedaço tem loop, senão Play Once).
	const json: any = soundFontInstrumentJson(waveName, Object.assign({}, sound.envelopeSource, { loops: false, length: sound.segmentLength }), tempo);
	json["chipWaveLoopStart"] = 0;
	json["chipWaveLoopEnd"] = sound.segmentLength;
	json["chipWaveLoopMode"] = keyMapLoops(sound) ? 0 : 2;
	return json;
}
