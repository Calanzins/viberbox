// ViberBox (faixas de áudio): grava o microfone enquanto a música toca e descobre em que ponto da
// gravação a música começou.
//
// O microfone e a saída da música entram no mesmo AudioWorklet, então os dois ficam no mesmo relógio, amostra
// por amostra. A contagem de 1 compasso faz cliques; procurando na saída gravada o mesmo clique que o Synth
// acabou de criar, dá para saber a amostra exata em que a música começa, sem depender de estimativas do navegador.
// Depois só falta descontar o atraso do fone e do microfone (o que o navegador informa).

import { Synth } from "../synth/synth";

const workletCode: string = `
registerProcessor("viberbox-recorder", class extends AudioWorkletProcessor {
	constructor() {
		super();
		this.running = true;
		this.count = 0;
		this.port.onmessage = () => { this.flush(); this.running = false; this.port.postMessage({ done: true }); };
	}
	flush() {
		if (this.count == 0) return;
		this.port.postMessage({ frame: this.frame, mic: this.mic.slice(0, this.count), song: this.song.slice(0, this.count) });
		this.count = 0;
	}
	process(inputs) {
		if (!this.running) return false;
		if (this.count == 0) {
			this.frame = currentFrame;
			this.mic = new Float32Array(2048);
			this.song = new Float32Array(2048);
		}
		const mic = inputs[0], song = inputs[1];
		if (mic.length == 1) this.mic.set(mic[0], this.count);
		else if (mic.length > 1) for (let i = 0; i < mic[0].length; i++) this.mic[this.count + i] = (mic[0][i] + mic[1][i]) * 0.5;
		if (song.length > 0) this.song.set(song[0], this.count);
		this.count += 128;
		if (this.count >= 2048) this.flush();
		return true;
	}
});`;

interface Chunk { frame: number; data: Float32Array; }
interface OutputBlock { index: number; playbackTime: number; data: Float32Array; }

export interface MicRecording {
	samples: Float32Array;
	sampleRate: number;
	songStart: number;      // segundos, na gravação, em que a voz corresponde ao começo da música
	songSeconds: number;    // quanto tempo de música tocou
	peak: number;
}

function loudIndex(data: Float32Array): number {
	for (let i: number = 0; i < data.length; i++) if (Math.abs(data[i]) > 0.0001) return i;
	return -1;
}

export class MicRecorder {
	public level: number = 0;         // volume do microfone agora, para o medidor
	public songSeconds: number = 0;   // tempo de música gravado até agora
	public countingIn: boolean = true;

	private _stream: MediaStream | null = null;
	private _source: MediaStreamAudioSourceNode | null = null;
	private _worklet: AudioWorkletNode | null = null;
	private _context: AudioContext | null = null;
	private _songNode: AudioNode | null = null;
	private readonly _mic: Chunk[] = [];
	private readonly _song: Chunk[] = [];
	private _whenDone: (() => void) | null = null;

	private _blockLength: number = 0;
	private _blockCount: number = 0;
	private _firstClick: OutputBlock | null = null;
	private _lastClick: OutputBlock | null = null;
	private _earliestBase: number = Infinity; // plano B: horário informado pelo navegador
	private _startBlock: number = -1;
	private _startIndex: number = 0;
	private _latency: number = 0;

	constructor(private readonly _synth: Synth) { }

	// Pede o microfone e deixa tudo pronto. Quem chama dá o play logo depois.
	public async open(): Promise<void> {
		if (navigator.mediaDevices == undefined || navigator.mediaDevices.getUserMedia == undefined || typeof AudioWorkletNode == "undefined") {
			throw new Error("This browser can't record audio here. Try an updated Chrome, Edge or Firefox.");
		}
		try {
			// Os tratamentos de chamada de voz estragam canto (cortam notas longas e mudam o volume).
			this._stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
		} catch (error) {
			const name: string = (error as any).name;
			if (name == "NotAllowedError") throw new Error("The microphone is blocked. Allow it for this site in the browser (icon next to the address) and try again.");
			if (name == "NotFoundError") throw new Error("No microphone was found.");
			throw new Error("Couldn't open the microphone: " + error);
		}
		try {
			this._synth.maintainLiveInput(); // liga o som, se estava desligado
			const context: AudioContext = this._synth.audioContext!;
			this._context = context;
			const url: string = URL.createObjectURL(new Blob([workletCode], { type: "application/javascript" }));
			try {
				await context.audioWorklet.addModule(url);
			} finally {
				URL.revokeObjectURL(url);
			}
			if (this._synth.audioContext != context || this._synth.outputNode == null) throw new Error("The audio restarted. Please try again.");
			this._source = context.createMediaStreamSource(this._stream!);
			this._worklet = new AudioWorkletNode(context, "viberbox-recorder", { numberOfInputs: 2, numberOfOutputs: 1 });
			this._worklet.port.onmessage = this._whenMessage;
			this._songNode = this._synth.outputNode;
			this._source.connect(this._worklet, 0, 0);
			this._songNode!.connect(this._worklet, 0, 1);
			this._worklet.connect(context.destination); // não faz som: só mantém o gravador funcionando
			this._synth.onAudioOutput = this._whenOutput;
		} catch (error) {
			this.close();
			throw error;
		}
	}

	private _whenMessage = (event: MessageEvent): void => {
		if (event.data.done) {
			if (this._whenDone != null) this._whenDone();
			return;
		}
		const mic: Float32Array = event.data.mic;
		this._mic.push({ frame: event.data.frame, data: mic });
		// A saída da música só serve para achar os cliques da contagem.
		if (this._startBlock == -1 || this._song.length == 0 || this.songSeconds < 1) this._song.push({ frame: event.data.frame, data: event.data.song });
		let peak: number = 0;
		for (let i: number = 0; i < mic.length; i++) peak = Math.max(peak, Math.abs(mic[i]));
		this.level = Math.max(peak, this.level * 0.85);
	}

	// O Synth chama isto a cada bloco de som que cria.
	private _whenOutput = (left: Float32Array, playbackTime: number, wasPlaying: boolean, wasCountingIn: boolean): void => {
		const index: number = this._blockCount++;
		// O Synth desliga o som logo que a música para; enquanto grava não pode, senão o fim da voz se perde.
		this._synth.liveInputEndTime = performance.now() + 10000;
		this._blockLength = left.length;
		const rate: number = this._context!.sampleRate;
		this._earliestBase = Math.min(this._earliestBase, playbackTime * rate - index * left.length);
		if (!wasPlaying) return;
		this._latency = this._estimateLatency();
		if (wasCountingIn) {
			if (loudIndex(left) != -1) {
				const block: OutputBlock = { index: index, playbackTime: playbackTime, data: left.slice() };
				if (this._firstClick == null) this._firstClick = block;
				this._lastClick = block;
			}
			if (!this._synth.countInMetronome) {
				// A contagem acabou dentro deste bloco: a música começou nesta amostra dele.
				const samplesAfter: number = this._synth.getSamplesIntoBar();
				this._startBlock = index;
				this._startIndex = left.length - samplesAfter;
				this.songSeconds = samplesAfter / rate;
				this.countingIn = false;
			}
		} else if (this._startBlock != -1) {
			this.songSeconds += left.length / rate;
		}
	}

	private _estimateLatency(): number {
		const context: any = this._context;
		const output: number = context.outputLatency > 0 ? context.outputLatency : context.baseLatency > 0 ? context.baseLatency : 0;
		const settings: any = this._stream!.getAudioTracks()[0].getSettings();
		const inputLatency: number = settings.latency > 0 ? settings.latency : 0;
		return Math.min(0.5, output + inputLatency);
	}

	// Posição (em amostras do relógio de áudio) em que um bloco saiu, procurando o som dele no que foi gravado.
	private _findBlock(block: OutputBlock, expected: number | null): number | null {
		const from: number = loudIndex(block.data);
		const length: number = Math.min(64, block.data.length - from);
		const first: number = this._song[0].frame;
		const song: Float32Array = MicRecorder._assemble(this._song);
		const matches = (position: number): boolean => {
			if (position < 0 || position + length > song.length) return false;
			for (let i: number = 0; i < length; i++) if (Math.abs(song[position + i] - block.data[from + i]) > 0.000001) return false;
			return true;
		};
		if (expected != null) {
			// Os cliques são iguais entre si: confere só onde este devia estar, ou alguns blocos depois se o
			// navegador engasgou e a música atrasou.
			for (let late: number = 0; late <= 16; late++) {
				if (matches(expected + late * this._blockLength + from - first)) return expected + late * this._blockLength;
			}
			return null;
		}
		for (let position: number = 0; position < song.length; position++) {
			if (matches(position)) return first + position - from;
		}
		return null;
	}

	private static _assemble(chunks: Chunk[]): Float32Array {
		if (chunks.length == 0) return new Float32Array(0);
		const last: Chunk = chunks[chunks.length - 1];
		const result: Float32Array = new Float32Array(last.frame + last.data.length - chunks[0].frame);
		for (const chunk of chunks) result.set(chunk.data, chunk.frame - chunks[0].frame);
		return result;
	}

	// Para de gravar. Devolve null se a música nem chegou a começar.
	public async finish(): Promise<MicRecording | null> {
		if (this._worklet == null || this._startBlock == -1) {
			this.close();
			return null;
		}
		// O fim da voz ainda está chegando: espera o atraso passar.
		await new Promise<void>((resolve) => setTimeout(resolve, this._latency * 1000 + 200));
		await new Promise<void>((resolve) => {
			this._whenDone = resolve;
			setTimeout(resolve, 1000);
			this._worklet!.port.postMessage("stop");
		});
		const rate: number = this._context!.sampleRate;
		this.close();
		if (this._mic.length == 0) return null;

		let base: number | null = null; // relógio de áudio no bloco 0
		if (this._firstClick != null && this._song.length > 0) {
			const first: number | null = this._findBlock(this._firstClick, null);
			if (first != null) {
				base = first - this._firstClick.index * this._blockLength;
				const last: number | null = this._findBlock(this._lastClick!, base + this._lastClick!.index * this._blockLength);
				if (last != null) base = last - this._lastClick!.index * this._blockLength;
			}
		}
		if (base == null) base = Math.round(this._earliestBase); // ex.: volume principal no zero

		const samples: Float32Array = MicRecorder._assemble(this._mic);
		let peak: number = 0;
		for (let i: number = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
		const startFrame: number = base + this._startBlock * this._blockLength + this._startIndex;
		return {
			samples: samples, sampleRate: rate, peak: peak, songSeconds: this.songSeconds,
			songStart: (startFrame - this._mic[0].frame) / rate + this._latency,
		};
	}

	// Solta o microfone (a luzinha do navegador apaga).
	public close(): void {
		if (this._synth.onAudioOutput == this._whenOutput) this._synth.onAudioOutput = null;
		if (this._source != null) this._source.disconnect();
		if (this._worklet != null) {
			if (this._songNode != null) try { this._songNode.disconnect(this._worklet); } catch (error) { /* o som já foi desligado */ }
			this._worklet.disconnect();
		}
		if (this._stream != null) for (const track of this._stream.getTracks()) track.stop();
		this._source = null;
		this._worklet = null;
		this._stream = null;
	}
}
