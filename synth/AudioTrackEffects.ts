// ViberBox (faixas de áudio): os efeitos de uma faixa são os mesmos dos instrumentos. Cada faixa guarda um
// "instrumento" que nunca toca notas: só empresta os sliders de efeito e o EQ. Assim o Synth usa exatamente
// o mesmo código nos dois casos. Esta lista diz quais efeitos valem para áudio, e serve para a tela e o link.

import { Config, EffectType, InstrumentType } from "./SynthConfig";
import { Instrument, FilterControlPoint } from "./synth";

export interface AudioEffectSetting {
	readonly name: string;  // nome do campo em Instrument
	readonly label: string;
	readonly tip: string;   // explicação que abre ao clicar no nome (TipPrompt)
	readonly min: number;
	readonly max: number;
	readonly middle?: boolean; // marca o meio do slider
	readonly options?: ReadonlyArray<string>; // lista em vez de slider
	readonly describe?: (value: number) => string;
}

export interface AudioEffect {
	readonly type: EffectType;
	readonly settings: ReadonlyArray<AudioEffectSetting>;
}

export const audioEffects: ReadonlyArray<AudioEffect> = [
	{ type: EffectType.panning, settings: [
		{ name: "pan", label: "Pan", tip: "pan", min: 0, max: Config.panMax, middle: true },
		{ name: "panDelay", label: "Pan Delay", tip: "panDelay", min: 0, max: 20 },
	] },
	{ type: EffectType.compressor, settings: [
		{ name: "compressorThreshold", label: "Threshold", tip: "compressorThreshold", min: 0, max: Config.compressorThresholdRange - 1, describe: (value) => (Config.compressorThresholdTopDb - value * Config.compressorThresholdStepDb) + " dB" },
		{ name: "compressorRatio", label: "Ratio", tip: "compressorRatio", min: 0, max: Config.compressorRatios.length - 1, describe: (value) => Config.compressorRatios[value] + ":1" },
		{ name: "sidechainChannel", label: "Sidechain", tip: "sidechain", min: -1, max: 1000, options: [] },
		{ name: "sidechainDuck", label: "‣ Duck", tip: "sidechain", min: 0, max: Config.sidechainDuckRange - 1 },
		{ name: "sidechainLength", label: "‣ Length", tip: "sidechain", min: 0, max: Config.sidechainLengths.length - 1, describe: (value) => Config.sidechainLengthNames[value] },
	] },
	{ type: EffectType.reverb, settings: [
		{ name: "reverb", label: "Reverb", tip: "reverb", min: 0, max: Config.reverbRange - 1 },
	] },
	{ type: EffectType.echo, settings: [
		{ name: "echoSustain", label: "Echo", tip: "echoSustain", min: 0, max: Config.echoSustainRange - 1 },
		{ name: "echoDelay", label: "Echo Delay", tip: "echoDelay", min: 0, max: Config.echoDelayRange - 1, describe: (value) => Math.round((value + 1) * Config.echoDelayStepTicks / (Config.ticksPerPart * Config.partsPerBeat) * 1000) / 1000 + " beat(s)" },
	] },
	{ type: EffectType.chorus, settings: [
		{ name: "chorus", label: "Chorus", tip: "chorus", min: 0, max: Config.chorusRange - 1 },
	] },
	{ type: EffectType.distortion, settings: [
		{ name: "distortion", label: "Distortion", tip: "distortion", min: 0, max: Config.distortionRange - 1 },
	] },
	{ type: EffectType.bitcrusher, settings: [
		{ name: "bitcrusherQuantization", label: "Bit Crush", tip: "bitcrusherQuantization", min: 0, max: Config.bitcrusherQuantizationRange - 1 },
		{ name: "bitcrusherFreq", label: "Freq Crush", tip: "bitcrusherFreq", min: 0, max: Config.bitcrusherFreqRange - 1 },
	] },
	{ type: EffectType.phaser, settings: [
		{ name: "phaserMix", label: "Phaser", tip: "phaserMix", min: 0, max: Config.phaserMixRange - 1 },
		{ name: "phaserFreq", label: "‣ Freq", tip: "phaserFreq", min: 0, max: Config.phaserFreqRange - 1 },
		{ name: "phaserFeedback", label: "‣ Feedback", tip: "phaserFeedback", min: 0, max: Config.phaserFeedbackRange - 1 },
		{ name: "phaserStages", label: "‣ Stages", tip: "phaserStages", min: Config.phaserMinStages, max: Config.phaserMaxStages },
	] },
	{ type: EffectType.ringModulation, settings: [
		{ name: "ringModulation", label: "Ring Mod", tip: "ringMod", min: 0, max: Config.ringModRange - 1 },
		{ name: "ringModulationHz", label: "‣ Hertz", tip: "RingModHz", min: 0, max: Config.ringModHzRange - 1, middle: true },
		{ name: "ringModWaveformIndex", label: "‣ Wave", tip: "ringModChipWave", min: 0, max: Config.operatorWaves.length - 1, options: Config.operatorWaves.map((wave) => wave.name) },
	] },
	{ type: EffectType.granular, settings: [
		{ name: "granular", label: "Granular", tip: "granular", min: 0, max: Config.granularRange },
		{ name: "grainAmounts", label: "‣ Freq", tip: "grainAmount", min: 0, max: Config.grainAmountsMax },
		{ name: "grainSize", label: "‣ Size", tip: "grainSize", min: Config.grainSizeMin / Config.grainSizeStep, max: Config.grainSizeMax / Config.grainSizeStep },
		{ name: "grainRange", label: "‣ Range", tip: "grainRange", min: 0, max: Config.grainRangeMax / Config.grainSizeStep },
	] },
	{ type: EffectType.invertWave, settings: [] },
];

export function createEffectsRack(): Instrument {
	const rack: Instrument = new Instrument(false, false);
	rack.setTypeAndReset(InstrumentType.chip, false, false);
	rack.effects = 0;
	rack.reverb = 10;         // para dar para ouvir assim que liga
	rack.phaserFreq = 12;
	rack.phaserStages = 6;
	rack.invertWave = true;   // aqui o efeito só existe ligado
	return rack;
}

export function rackHasEffects(rack: Instrument): boolean {
	return rack.effects != 0 || rack.eqFilter.controlPointCount > 0;
}

// Só guarda os efeitos ligados. Devolve null se não há nenhum.
export function rackToJsonObject(rack: Instrument): any {
	if (!rackHasEffects(rack)) return null;
	const result: any = {};
	if (rack.effects != 0) {
		result.e = rack.effects;
		result.p = {};
		for (const effect of audioEffects) {
			if ((rack.effects & (1 << effect.type)) == 0) continue;
			for (const setting of effect.settings) result.p[setting.name] = (<any>rack)[setting.name];
		}
	}
	if (rack.eqFilter.controlPointCount > 0) {
		result.q = rack.eqFilter.controlPoints.slice(0, rack.eqFilter.controlPointCount).map((point: FilterControlPoint) => [point.type, point.freq, point.gain]);
	}
	return result;
}

export function rackFromJsonObject(object: any): Instrument | null {
	if (object == null || typeof object != "object") return null;
	const rack: Instrument = createEffectsRack();
	for (const effect of audioEffects) {
		if (((object.e | 0) & (1 << effect.type)) == 0) continue;
		rack.effects |= 1 << effect.type;
		for (const setting of effect.settings) {
			const value: any = object.p != null ? object.p[setting.name] : undefined;
			if (typeof value == "number" && isFinite(value)) (<any>rack)[setting.name] = Math.max(setting.min, Math.min(setting.max, Math.round(value)));
		}
	}
	if (Array.isArray(object.q)) {
		for (const point of object.q.slice(0, Config.filterMaxPoints)) {
			if (!Array.isArray(point) || !point.every((value: any) => typeof value == "number" && isFinite(value))) continue;
			if (point.length < 3 || point[0] < 0 || point[0] >= Config.filterTypeNames.length) continue;
			rack.eqFilter.addPoint(point[0] | 0, Math.max(0, Math.min(Config.filterFreqRange - 1, Math.round(point[1]))), Math.max(0, Math.min(Config.filterGainRange - 1, Math.round(point[2]))));
		}
	}
	return rackHasEffects(rack) ? rack : null;
}
