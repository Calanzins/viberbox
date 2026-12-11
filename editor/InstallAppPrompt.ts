// ViberBox: opção "Install App..." do menu File.
//
// Chrome e Edge (Android e computador) avisam quando o site pode ser instalado, com o evento
// "beforeinstallprompt". Esse aviso é guardado aqui e, quando a pessoa clica na opção do menu,
// abre a janela oficial de instalação do navegador. Firefox e Safari não têm esse aviso, então
// para eles abre a janela abaixo, com os passos de instalação daquele navegador.

import { SongDocument } from "./SongDocument";
import { Prompt } from "./Prompt";
import { HTML } from "imperative-html/dist/esm/elements-strict";

const { button, div, h2, p } = HTML;

// O aviso do navegador (só existe no Chrome/Edge, e só pode ser usado uma vez).
let installEvent: any = null;
const installAvailabilityListeners: (() => void)[] = [];

window.addEventListener("beforeinstallprompt", (event: Event) => {
	event.preventDefault(); // Não deixa o navegador mostrar o aviso sozinho; o menu cuida disso.
	installEvent = event;
	for (const listener of installAvailabilityListeners) listener();
});
window.addEventListener("appinstalled", () => {
	installEvent = null;
	for (const listener of installAvailabilityListeners) listener();
});

// Chamado quando muda algo (o navegador avisou que dá para instalar, ou o app foi instalado).
export function onInstallAvailabilityChanged(listener: () => void): void {
	installAvailabilityListeners.push(listener);
}

// Verdadeiro quando o ViberBox já está aberto como app instalado (sem barra do navegador).
export function isRunningAsInstalledApp(): boolean {
	return window.matchMedia("(display-mode: standalone)").matches || (<any>navigator).standalone === true;
}

// Tenta abrir a janela oficial de instalação. Devolve false se o navegador não oferece isso.
export function tryNativeInstall(): boolean {
	if (installEvent == null) return false;
	const event: any = installEvent;
	installEvent = null; // O mesmo aviso não pode ser usado de novo.
	event.prompt();
	return true;
}

// Escolhe as instruções pelo navegador e pelo aparelho.
function installInstructions(): string[] {
	const agent: string = navigator.userAgent;
	const isAndroid: boolean = /Android/i.test(agent);
	const isIOS: boolean = /iPhone|iPad|iPod/i.test(agent) || (navigator.platform == "MacIntel" && navigator.maxTouchPoints > 1);
	const isFirefox: boolean = /Firefox|FxiOS/i.test(agent);
	if (isIOS) {
		return [
			"On iPhone and iPad: tap the Share button (the square with an arrow), then \"Add to Home Screen\".",
			"ViberBox will get its own icon and open without the browser bar.",
		];
	}
	if (isAndroid && isFirefox) {
		return [
			"In Firefox for Android: tap the ⋮ menu, then \"Install\" (or \"Add to Home screen\").",
			"ViberBox will get its own icon and open like an app.",
		];
	}
	if (isAndroid) {
		return [
			"Tap your browser's ⋮ menu, then \"Install app\" or \"Add to Home screen\".",
			"If the option isn't there yet, use ViberBox for a little while and try again.",
		];
	}
	if (isFirefox) {
		return [
			"Firefox on computers can't install sites as apps, but ViberBox already works offline here: after opening it once with internet, it opens even without a connection.",
			"Want it in its own window with an icon? Open ViberBox once in Microsoft Edge or Google Chrome and choose \"Install\" from this same menu.",
		];
	}
	return [
		"Look for the install icon at the right side of your browser's address bar, or in the browser menu choose \"Install ViberBox\" / \"Apps > Install this site as an app\".",
		"If you don't see it, use ViberBox for a little while and try again.",
	];
}

export class InstallAppPrompt implements Prompt {
	private readonly _okayButton: HTMLButtonElement = button({ class: "okayButton", style: "width: 45%;" }, "Okay");
	private readonly _cancelButton: HTMLButtonElement = button({ class: "cancelButton" });

	public readonly container: HTMLDivElement = div({ class: "prompt noSelection", style: "width: 300px;" },
		h2("Install ViberBox"),
		...installInstructions().map((text: string) => p({ style: "text-align: left; margin: 0.5em 0;" }, text)),
		p({ style: "text-align: left; margin: 0.5em 0; opacity: 0.8;" }, "The installed app is the same ViberBox as this site and updates by itself whenever you open it with internet."),
		div({ style: "display: flex; flex-direction: row-reverse; justify-content: space-between;" }, this._okayButton),
		this._cancelButton,
	);

	constructor(private _doc: SongDocument) {
		this._okayButton.addEventListener("click", this._close);
		this._cancelButton.addEventListener("click", this._close);
	}

	private _close = (): void => {
		this._doc.undo();
	}

	public cleanUp = (): void => {
		this._okayButton.removeEventListener("click", this._close);
		this._cancelButton.removeEventListener("click", this._close);
	}
}
