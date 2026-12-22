// Copyright (c) 2012-2022 John Nesky and contributing authors, distributed under the MIT license, see accompanying the LICENSE.md file.

import { FilterCoefficients, FrequencyResponse } from "../synth/filtering";
import { FilterType, Config } from "../synth/SynthConfig";
import { FilterSettings, FilterControlPoint, Instrument, Song } from "../synth/synth";
import { SongDocument } from "./SongDocument";
import { HTML, SVG } from "imperative-html/dist/esm/elements-strict";
import { ColorConfig } from "./ColorConfig";
import { ChangeSequence, UndoableChange } from "./Change";
import { ChangeFilterPointType, ChangeSongFilterAddPoint, ChangeSongFilterMovePoint, ChangeSongFilterSettings, ChangeFilterAddPoint, ChangeFilterMovePoint, ChangeFilterSettings, FilterMoveData } from "./changes";
import { prettyNumber } from "./EditorConfig";

export class FilterEditor {
    private _editorWidth: number = 120;
    private _editorHeight: number = 26;
    private readonly _responsePath: SVGPathElement = SVG.path({ fill: ColorConfig.uiWidgetBackground, "pointer-events": "none" });
    //private readonly _octaves: SVGSVGElement = SVG.svg({"pointer-events": "none", overflow: "visible"});
    private _indicators: SVGTextElement[] = [];
    private _subFilters: FilterSettings[] = [];
    private _writingMods: boolean = false;
    private readonly _controlPointPath: SVGPathElement = SVG.path({ fill: "currentColor", "pointer-events": "none" });
    private readonly _dottedLinePath: SVGPathElement = SVG.path({ fill: "none", stroke: "currentColor", "stroke-width": 1, "stroke-dasharray": "3, 2", "pointer-events": "none" });
    private readonly _highlight: SVGCircleElement = SVG.circle({ fill: "white", stroke: "none", "pointer-events": "none", r: 4 });
    private readonly _svg: SVGSVGElement = SVG.svg({ style: `background-color: ${ColorConfig.editorBackground}; touch-action: none;`, width: "100%", height: "100%", viewBox: "0 0 " + this._editorWidth + " " + this._editorHeight, preserveAspectRatio: "none" },
        this._responsePath,
        //this._octaves,
        this._dottedLinePath,
        this._highlight,
        this._controlPointPath,
    );
    private selfUndoSettings: String[] = [];
    private selfUndoHistoryPos: number = 0;
    private readonly _label: HTMLDivElement = HTML.div({ style: "position: absolute; bottom: 0; left: 2px; font-size: 8px; line-height: 1; pointer-events: none;" });

    public coordText: HTMLElement | null = null;
    public readonly container: HTMLElement = HTML.div({ class: "filterEditor", style: "height: 100%; position: relative;" },
        this._svg,
        this._label,
    );
    private _pointRadius: number = 2;

    private _useNoteFilter: boolean = false;
    private _larger: boolean = false;
    private _touchMode: boolean = false;
    private _mouseX: number = 0;
    private _mouseY: number = 0;
    private _mouseOver: boolean = false;
    private _mouseDown: boolean = false;
    private _mouseDragging: boolean = false;
    private _addingPoint: boolean = false;
    private _deletingPoint: boolean = false;
    private _addedType: FilterType = FilterType.peak;
    private _selectedIndex: number = 0;
    private _freqStart: number = 0;
    private _gainStart: number = 0;
    private _dragChange: UndoableChange | null = null;
    private _subfilterIndex: number = 0;

    private _filterSettings: FilterSettings;
    private _useFilterSettings: FilterSettings;
    private _renderedSelectedIndex: number = -1;
    private _renderedPointCount: number = -1;
    private _renderedPointTypes: number = -1;
    private _renderedPointFreqs: number = -1;
    private _renderedPointGains: number = -1;
    //private _renderedKey: number = -1;

    private _forSong: boolean = false;

    constructor(private _doc: SongDocument, useNoteFilter: boolean = false, larger: boolean = false, forSong: boolean = false, size: { width: number, height: number } | null = null) {
        this._useNoteFilter = useNoteFilter;
        this._larger = larger;
        this._forSong = forSong;
        if (size != null) {
            // ViberBox (faixas de áudio): um editor maior que o do instrumento, sem precisar da janela de zoom.
            this._editorWidth = size.width;
            this._editorHeight = size.height;
            this._pointRadius = 4;
            this._svg.setAttribute("viewBox", "0 0 " + size.width + " " + size.height);
            this._highlight.setAttribute("r", "6");
        }

        if (this._larger) {
            this.container.addEventListener("keydown", this._whenKeyPressed)
            this._editorWidth = 1200;
            this._editorHeight = 260;
            this._pointRadius = 14;
            // A bit of vertical spacing on viewBox so that numbers will show.
            this._svg.setAttribute("viewBox", "0 -20 " + this._editorWidth + " " + (this._editorHeight + 30));
            this._label.style.setProperty("font-size", "16px");
            this._label.style.setProperty("position", "");
            this._label.style.setProperty("bottom", "-16px");
            this._label.style.setProperty("min-height", "1em");
            this._dottedLinePath.style.setProperty("stroke-width", "3");
            this._dottedLinePath.style.setProperty("stroke-dasharray", "6, 4");
            this._dottedLinePath.setAttribute("color", ColorConfig.getChannelColor(this._doc.song, this._doc.channel).primaryNote);
            this.container.style.setProperty("width", "85%");
            this._highlight.setAttribute("r", "20");
            this._controlPointPath.setAttribute("fill", ColorConfig.getChannelColor(this._doc.song, this._doc.channel).primaryNote);

            for (let i: number = 0; i < Config.filterMaxPoints; i++) {
                this._indicators[i] = SVG.text();
                this._indicators[i].setAttribute("fill", ColorConfig.invertedText);
                this._indicators[i].setAttribute("text-anchor", "middle");
                this._indicators[i].setAttribute("dominant-baseline", "central");
                this._indicators[i].setAttribute("pointer-events", "none");
                this._indicators[i].setAttribute("font-weight", "bolder");
                this._indicators[i].textContent = "" + (i + 1);
                this._indicators[i].style.setProperty("display", "none");
                if (i > 8) { //two digit
                    this._indicators[i].style.setProperty("font-size", "19px");
                } else {
                    this._indicators[i].style.setProperty("font-size", "24px");
                }
                
                this._svg.appendChild(this._indicators[i]);
            }

            // Push initial state
            let filterSettings: FilterSettings;
            const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
            if (this._forSong) {
                filterSettings = this._doc.song.eqFilter;
            } else {
                filterSettings = this._useNoteFilter ? instrument.noteFilter : instrument.eqFilter;
            }
            this.selfUndoSettings.push(JSON.stringify(filterSettings.toJsonObject()));

            this._subFilters[0] = filterSettings;
            for (let i: number = 1; i < Config.filterMorphCount; i++) {
                if (this._forSong) {
                    const subFilter: FilterSettings | null = this._doc.song.eqSubFilters[i];
                    if (subFilter != null) {
                        let parsedFilter: FilterSettings = new FilterSettings();
                        parsedFilter.fromJsonObject(subFilter.toJsonObject());
                        this._subFilters[i] = parsedFilter;
                    }
                } else {
                    const subFilter: FilterSettings | null = this._useNoteFilter ? instrument.noteSubFilters[i] : instrument.eqSubFilters[i];
                    if (subFilter != null) {
                        let parsedFilter: FilterSettings = new FilterSettings();
                        parsedFilter.fromJsonObject(subFilter.toJsonObject());
                        this._subFilters[i] = parsedFilter;
                    }
                }
            }
        }

        this.container.addEventListener("mousedown", this._whenMousePressed);
        this.container.addEventListener("mouseover", this._whenMouseOver);
        this.container.addEventListener("mouseout", this._whenMouseOut);
        document.addEventListener("mousemove", this._whenMouseMoved);
        document.addEventListener("mouseup", this._whenCursorReleased);

        this.container.addEventListener("touchstart", this._whenTouchPressed);
        this.container.addEventListener("touchmove", this._whenTouchMoved);
        this.container.addEventListener("touchend", this._whenCursorReleased);
        this.container.addEventListener("touchcancel", this._whenCursorReleased);
    }

    private _whenKeyPressed = (event: KeyboardEvent): void => {
        if (event.keyCode == 90) { // z
            this.undo();
            event.stopPropagation();
        }
        if (event.keyCode == 89) { // y
            this.redo();
            event.stopPropagation();
        }
    }

    private _xToFreq(x: number): number {
        return Config.filterFreqRange * x / this._editorWidth - 0.5;
    }
    private _freqToX(freq: number): number {
        return this._editorWidth * (freq + 0.5) / Config.filterFreqRange;
    }
    private _yToGain(y: number): number {
        return (Config.filterGainRange - 1) * (1 - (y - .5) / (this._editorHeight - 1));
    }
    private _gainToY(gain: number): number {
        return (this._editorHeight - 1) * (1 - gain / (Config.filterGainRange - 1)) + .5;
    }

    private _whenMouseOver = (event: MouseEvent): void => {
        this._mouseOver = true;

        if (!this._larger)
            this._controlPointPath.style.setProperty("fill", "currentColor");
    }

    private _whenMouseOut = (event: MouseEvent): void => {
        this._mouseOver = false;
        this._updatePath();

        if (this.coordText != null) {
            this.coordText.innerText = "";
        }
    }

    // ViberBox: duplo clique (ou dois toques) num ponto troca entre "peak" e "low shelf".
    // Como um clique num ponto o apaga, o apagar de peak/low shelf espera um pouco: se vier o 2º clique, troca o tipo.
    private _pendingDeleteTimer: number = -1;
    private _pendingDeleteIndex: number = -1;
    private _pendingDeletePoint: FilterControlPoint | null = null;
    private _lastTapIndex: number = -1;
    private _lastTapTime: number = 0;
    private static readonly _doubleClickMs: number = 300;

    private _isShelfOrPeak(point: FilterControlPoint): boolean {
        return point.type == FilterType.peak || point.type == FilterType.lowShelf;
    }

    private _pointIndexAtMouse(): number {
        let nearestIndex: number = -1;
        let nearestDistance: number = 13 * (1 + +this._larger);
        for (let i: number = 0; i < this._useFilterSettings.controlPointCount; i++) {
            const point: FilterControlPoint = this._useFilterSettings.controlPoints[i];
            const distance: number = Math.sqrt(Math.pow(this._freqToX(point.freq) - this._mouseX, 2) + Math.pow(this._gainToY(point.gain) - this._mouseY, 2));
            if (distance <= nearestDistance) {
                nearestDistance = distance;
                nearestIndex = i;
            }
        }
        return nearestIndex;
    }

    private _togglePointType(index: number): void {
        const point: FilterControlPoint = this._useFilterSettings.controlPoints[index];
        if (point == undefined || !this._isShelfOrPeak(point)) return;
        const newType: FilterType = point.type == FilterType.peak ? FilterType.lowShelf : FilterType.peak;
        if (this._larger) {
            // No editor grande (zoom), a troca entra no histórico próprio dele, como os outros movimentos.
            point.type = newType;
            this._doc.notifier.changed();
            this.selfUndoSettings.length = this.selfUndoHistoryPos + 1;
            this.selfUndoSettings.push(JSON.stringify(this._filterSettings.toJsonObject()));
            this.selfUndoHistoryPos++;
        } else {
            this._doc.record(new ChangeFilterPointType(this._doc, point, point.type, newType));
        }
        this._updatePath();
    }

    private _deletePoint(point: FilterControlPoint, index: number): void {
        if (index >= this._useFilterSettings.controlPointCount || this._useFilterSettings.controlPoints[index] !== point) return;
        if (this._forSong) {
            const change: ChangeSongFilterAddPoint = new ChangeSongFilterAddPoint(this._doc, this._useFilterSettings, point, index, true);
            if (!this._larger) this._doc.record(change);
        } else {
            const change: ChangeFilterAddPoint = new ChangeFilterAddPoint(this._doc, this._useFilterSettings, point, index, this._useNoteFilter, true);
            if (!this._larger) this._doc.record(change);
        }
        if (this._larger) {
            this.selfUndoSettings.length = this.selfUndoHistoryPos + 1;
            this.selfUndoSettings.push(JSON.stringify(this._filterSettings.toJsonObject()));
            this.selfUndoHistoryPos++;
        }
        this._updatePath();
    }

    private _runPendingDelete(): void {
        if (this._pendingDeleteTimer != -1) clearTimeout(this._pendingDeleteTimer);
        this._pendingDeleteTimer = -1;
        const point: FilterControlPoint | null = this._pendingDeletePoint;
        const index: number = this._pendingDeleteIndex;
        this._pendingDeletePoint = null;
        this._pendingDeleteIndex = -1;
        if (point != null) this._deletePoint(point, index);
    }

    private _whenMousePressed = (event: MouseEvent): void => {
        event.preventDefault();
        this._touchMode = false;
        const boundingRect: ClientRect = this._svg.getBoundingClientRect();
        this._mouseX = ((event.clientX || event.pageX) - boundingRect.left) * this._editorWidth / (boundingRect.right - boundingRect.left);
        this._mouseY = ((event.clientY || event.pageY) - boundingRect.top) * this._editorHeight / (boundingRect.bottom - boundingRect.top);
        if (isNaN(this._mouseX)) this._mouseX = 0;
        if (isNaN(this._mouseY)) this._mouseY = 0;
        this._whenCursorPressed();
    }

    private _whenTouchPressed = (event: TouchEvent): void => {
        event.preventDefault();
        this._touchMode = true;
        const boundingRect: ClientRect = this._svg.getBoundingClientRect();
        this._mouseX = (event.touches[0].clientX - boundingRect.left) * this._editorWidth / (boundingRect.right - boundingRect.left);
        this._mouseY = (event.touches[0].clientY - boundingRect.top) * this._editorHeight / (boundingRect.bottom - boundingRect.top);
        if (isNaN(this._mouseX)) this._mouseX = 0;
        if (isNaN(this._mouseY)) this._mouseY = 0;
        this._whenCursorPressed();
    }

    private _whenMouseMoved = (event: MouseEvent): void => {
        if (this.container.offsetParent == null) return;
        const boundingRect: ClientRect = this._svg.getBoundingClientRect();
        this._mouseX = ((event.clientX || event.pageX) - boundingRect.left) * this._editorWidth / (boundingRect.right - boundingRect.left);
        this._mouseY = ((event.clientY || event.pageY) - boundingRect.top) * this._editorHeight / (boundingRect.bottom - boundingRect.top);
        if (isNaN(this._mouseX)) this._mouseX = 0;
        if (isNaN(this._mouseY)) this._mouseY = 0;
        if (!this._mouseDown) this._updateCursor();

        this._whenCursorMoved();
    }

    private _whenTouchMoved = (event: TouchEvent): void => {
        if (this.container.offsetParent == null) return;
        if (this._mouseDown) event.preventDefault();
        const boundingRect: ClientRect = this._svg.getBoundingClientRect();
        this._mouseX = (event.touches[0].clientX - boundingRect.left) * this._editorWidth / (boundingRect.right - boundingRect.left);
        this._mouseY = (event.touches[0].clientY - boundingRect.top) * this._editorHeight / (boundingRect.bottom - boundingRect.top);
        if (isNaN(this._mouseX)) this._mouseX = 0;
        if (isNaN(this._mouseY)) this._mouseY = 0;
        if (!this._mouseDown) this._updateCursor();
        this._whenCursorMoved();
    }

    private _whenCursorPressed(): void {
        if (this._pendingDeletePoint != null) {
            if (this._pointIndexAtMouse() == this._pendingDeleteIndex && !this._writingMods) {
                // 2º clique no mesmo ponto: em vez de apagar, troca o tipo.
                clearTimeout(this._pendingDeleteTimer);
                const index: number = this._pendingDeleteIndex;
                this._pendingDeleteTimer = -1;
                this._pendingDeletePoint = null;
                this._pendingDeleteIndex = -1;
                this._togglePointType(index);
                return;
            }
            this._runPendingDelete();
        }
        this._mouseDown = true;
        const sequence: ChangeSequence = new ChangeSequence();
        this._dragChange = sequence;
        this._doc.setProspectiveChange(this._dragChange);
        this._updateCursor();
        this._whenCursorMoved();
    }

    private _updateCursor(): void {
        this._freqStart = this._xToFreq(this._mouseX);
        this._gainStart = this._yToGain(this._mouseY);

        this._addingPoint = true;
        this._selectedIndex = -1;
        let nearestDistance: number = Number.POSITIVE_INFINITY;
        for (let i: number = 0; i < this._useFilterSettings.controlPointCount; i++) {
            const point: FilterControlPoint = this._useFilterSettings.controlPoints[i];
            const distance: number = Math.sqrt(Math.pow(this._freqToX(point.freq) - this._mouseX, 2) + Math.pow(this._gainToY(point.gain) - this._mouseY, 2));
            if ((distance <= 13 * (1 + +this._larger) || this._useFilterSettings.controlPointCount >= Config.filterMaxPoints) && distance < nearestDistance) {
                nearestDistance = distance;
                this._selectedIndex = i;
                this._addingPoint = false;
            }
        }
        if (this._addingPoint) {
            const ratio: number = this._mouseX / this._editorWidth;
            if (ratio < 0.2) {
                this._addedType = FilterType.highPass;
            } else if (ratio < 0.8) {
                this._addedType = FilterType.peak;
            } else {
                this._addedType = FilterType.lowPass;
            }
        }
    }

    private _whenCursorMoved(): void {
        if (this._writingMods) {
            if (this._forSong) {
                this._useFilterSettings = this._getTargetFilterSettingsForSong(this._doc.song);
            } else {
                const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
                this._useFilterSettings = this._getTargetFilterSettings(instrument);
            }
            if (this._dragChange != null) {
                if (this._dragChange instanceof ChangeSequence && this._dragChange.checkFirst() instanceof ChangeFilterMovePoint) {
                    const data: FilterMoveData = ((this._dragChange as ChangeSequence).checkFirst() as ChangeFilterMovePoint).getMoveData(true);
                    const newPoint: FilterControlPoint | null = this._useFilterSettings.controlPoints[this._selectedIndex];

                    if (newPoint == null || newPoint.type != data.point.type) {
                        this._dragChange = null;
                        this._writingMods = false;
                        this._mouseDown = false;
                    } else {
                        newPoint.freq = data.freq;
                        newPoint.gain = data.gain;
                    }
                } else if (this._forSong && this._dragChange instanceof ChangeSequence && this._dragChange.checkFirst() instanceof ChangeSongFilterMovePoint) {
                    const data: FilterMoveData = ((this._dragChange as ChangeSequence).checkFirst() as ChangeSongFilterMovePoint).getMoveData(true);
                    const newPoint: FilterControlPoint | null = this._useFilterSettings.controlPoints[this._selectedIndex];

                    if (newPoint == null || newPoint.type != data.point.type) {
                        this._dragChange = null;
                        this._writingMods = false;
                        this._mouseDown = false;
                    } else {
                        newPoint.freq = data.freq;
                        newPoint.gain = data.gain;
                    }
                } else {
                    this._dragChange = null;
                    this._writingMods = false;
                    this._mouseDown = false;
                }
            }
        }

        if (this._dragChange != null && (this._doc.lastChangeWas(this._dragChange) || this._writingMods)) {
            this._dragChange.undo();
        } else {
            this._mouseDown = false;
        }
        this._dragChange = null;
        this._deletingPoint = false;

        if (this.coordText != null && !this._mouseDown) {
            let gain: number = Math.round(this._yToGain(this._mouseY));
            let freq: number = Math.round(this._xToFreq(this._mouseX));
            if (freq >= 0 && freq < Config.filterFreqRange && gain >= 0 && gain < Config.filterGainRange)
                this.coordText.innerText = "(" + freq + ", " + gain + ")";
            else
                this.coordText.innerText = "";
        }

        if (this._mouseDown) {
            const sequence: ChangeSequence = new ChangeSequence();
            this._dragChange = sequence;
            this._doc.setProspectiveChange(this._dragChange);

            if (this._addingPoint) {
                const gain: number = Math.max(0, Math.min(Config.filterGainRange - 1, Math.round(this._yToGain(this._mouseY))));
                const freq: number = this._findNearestFreqSlot(this._useFilterSettings, this._xToFreq(this._mouseX), -1);
                if (freq >= 0 && freq < Config.filterFreqRange) {
                    const point: FilterControlPoint = new FilterControlPoint();
                    point.type = this._addedType;
                    point.freq = freq;
                    point.gain = gain;

                    if (this._forSong) {
                        sequence.append(new ChangeSongFilterAddPoint(this._doc, this._useFilterSettings, point, this._useFilterSettings.controlPointCount));
                    } else {
                        sequence.append(new ChangeFilterAddPoint(this._doc, this._useFilterSettings, point, this._useFilterSettings.controlPointCount, this._useNoteFilter));
                    }

                    if (this.coordText != null) {
                        this.coordText.innerText = "(" + freq + ", " + gain + ")";
                    }
                } else {
                    this._deletingPoint = true;
                }
            } else if (this._selectedIndex >= this._useFilterSettings.controlPointCount || this._selectedIndex == -1) {
                this._dragChange = null;
                this._mouseDown = false;
            } else {
                const freqDelta: number = this._xToFreq(this._mouseX) - this._freqStart;
                const gainDelta: number = this._yToGain(this._mouseY) - this._gainStart;
                let point: FilterControlPoint = this._useFilterSettings.controlPoints[this._selectedIndex];
                const gain: number = Math.max(0, Math.min(Config.filterGainRange - 1, Math.round(point.gain + gainDelta)));
                const freq: number = this._findNearestFreqSlot(this._useFilterSettings, point.freq + freqDelta, this._selectedIndex);

                if (Math.round(freqDelta) != 0.0 || Math.round(gainDelta) != 0.0 || freq != point.freq || gain != point.gain) {
                    this._mouseDragging = true;
                }

                if (freq >= 0 && freq < Config.filterFreqRange) {
                    if (this._forSong) {
                        sequence.append(new ChangeSongFilterMovePoint(this._doc, point, point.freq, freq, point.gain, gain, this._selectedIndex));
                    } else {
                        sequence.append(new ChangeFilterMovePoint(this._doc, point, point.freq, freq, point.gain, gain, this._useNoteFilter, this._selectedIndex));
                    }
                    if (this.coordText != null) {
                        this.coordText.innerText = "(" + freq + ", " + gain + ")";
                        if (!this._writingMods) {
                            if (this._forSong) {
                                this._doc.song.tmpEqFilterStart = this._doc.song.eqFilter;
                                this._doc.song.tmpEqFilterEnd = null;
                            } else {
                                const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
                                instrument.tmpEqFilterStart = instrument.eqFilter;
                                instrument.tmpEqFilterEnd = null;
                                instrument.tmpNoteFilterStart = instrument.noteFilter;
                                instrument.tmpNoteFilterEnd = null;
                            }
                        }
                    }
                } else {
                    if (this._forSong) {
                        sequence.append(new ChangeSongFilterAddPoint(this._doc, this._useFilterSettings, point, this._selectedIndex, true));
                    } else {
                        sequence.append(new ChangeFilterAddPoint(this._doc, this._useFilterSettings, point, this._selectedIndex, this._useNoteFilter, true));
                    }                    this._deletingPoint = true;
                }
            }
        }
        if (this._mouseDown || this._mouseOver) {
            this._updatePath();
        }
    }

    private _whenCursorReleased = (event: Event): void => {
        if (this._writingMods) {
            if (this._forSong) {
                this._useFilterSettings = this._getTargetFilterSettingsForSong(this._doc.song);
            } else {
                const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
                this._useFilterSettings = this._getTargetFilterSettings(instrument);
            }
        }

        if (this.container.offsetParent == null) return;
        if (this._mouseDown && (this._doc.lastChangeWas(this._dragChange) || this._writingMods) && this._dragChange != null) {
            if (!this._addingPoint && !this._mouseDragging && this._touchMode && !this._writingMods && this._selectedIndex != -1 && this._selectedIndex < this._useFilterSettings.controlPointCount) {
                // Celular: dois toques rápidos no mesmo ponto trocam o tipo (um toque não apaga ponto no celular).
                const now: number = performance.now();
                if (this._lastTapIndex == this._selectedIndex && now - this._lastTapTime < FilterEditor._doubleClickMs + 100) {
                    this._lastTapIndex = -1;
                    this._togglePointType(this._selectedIndex);
                } else {
                    this._lastTapIndex = this._selectedIndex;
                    this._lastTapTime = now;
                }
            } else if (!this._addingPoint && !this._mouseDragging && !this._touchMode && !this._writingMods && this._selectedIndex != -1 && this._selectedIndex < this._useFilterSettings.controlPointCount && this._isShelfOrPeak(this._useFilterSettings.controlPoints[this._selectedIndex])) {
                // Espera um pouco antes de apagar, para dar tempo do duplo clique.
                this._pendingDeletePoint = this._useFilterSettings.controlPoints[this._selectedIndex];
                this._pendingDeleteIndex = this._selectedIndex;
                this._pendingDeleteTimer = window.setTimeout(() => this._runPendingDelete(), FilterEditor._doubleClickMs);
                this._dragChange = null;
                this._mouseDragging = false;
                this._deletingPoint = false;
                this._mouseDown = false;
                this._writingMods = false;
                this._updateCursor();
                return;
            } else if (!this._addingPoint && !this._mouseDragging && !this._touchMode) {
                if (this._selectedIndex < this._useFilterSettings.controlPointCount && this._selectedIndex != -1) {
                    const point: FilterControlPoint = this._useFilterSettings.controlPoints[this._selectedIndex];
                    if (this._forSong) {
                        let change: ChangeSongFilterAddPoint = new ChangeSongFilterAddPoint(this._doc, this._useFilterSettings, point, this._selectedIndex, true);
                        if (!this._larger) {
                                this._doc.record(change);
                            }
                    } else {
                        let change: ChangeFilterAddPoint = new ChangeFilterAddPoint(this._doc, this._useFilterSettings, point, this._selectedIndex, this._useNoteFilter, true);
                        if (!this._larger) {
                                this._doc.record(change);
                            }
                    }
                }
            } else if (!this._larger) {
                this._doc.record(this._dragChange);
            }
            this._updatePath();
            if (this._larger) {
                this.selfUndoSettings.length = this.selfUndoHistoryPos + 1;
                this.selfUndoSettings.push(JSON.stringify(this._filterSettings.toJsonObject()));
                this.selfUndoHistoryPos++;
            }
        }
        this._dragChange = null;
        this._mouseDragging = false;
        this._deletingPoint = false;
        this._mouseDown = false;
        this._writingMods = false;
        this._updateCursor();
    }

    private _findNearestFreqSlot(filterSettings: FilterSettings, targetFreq: number, ignoreIndex: number): number {
        const roundedFreq: number = Math.round(targetFreq);
        let lowerFreq: number = roundedFreq;
        let upperFreq: number = roundedFreq;
        let tryingLower: boolean = (roundedFreq <= targetFreq);
        while (true) {
            let foundConflict: boolean = false;
            const currentFreq: number = tryingLower ? lowerFreq : upperFreq;
            for (let i: number = 0; i < filterSettings.controlPointCount; i++) {
                if (i == ignoreIndex) continue;
                if (filterSettings.controlPoints[i].freq == currentFreq) {
                    foundConflict = true;
                    break;
                }
            }
            if (!foundConflict) return currentFreq;
            tryingLower = !tryingLower;
            if (tryingLower) lowerFreq--;
            if (!tryingLower) upperFreq++;
        }
    }

    private static _circlePath(cx: number, cy: number, radius: number, reverse: boolean = false): string {
        return `M ${cx - radius} ${cy} ` +
            `a ${radius} ${radius} 0 1 ${reverse ? 1 : 0} ${radius * 2} 0 ` +
            `a ${radius} ${radius} 0 1 ${reverse ? 1 : 0} ${-radius * 2} 0 `;
    }

    private _updatePath(): void {
        this._highlight.style.display = "none";
        this._label.textContent = "";

        let controlPointPath: string = "";
        let dottedLinePath: string = "";
        for (let i: number = 0; i < this._useFilterSettings.controlPointCount; i++) {
            const point: FilterControlPoint = this._useFilterSettings.controlPoints[i];
            const pointX: number = this._freqToX(point.freq);
            const pointY: number = this._gainToY(point.gain);

            controlPointPath += FilterEditor._circlePath(pointX, pointY, this._pointRadius);

            if (point.type == FilterType.highPass || point.type == FilterType.lowShelf) {
                dottedLinePath += "M " + 0 + " " + pointY + " L " + pointX + " " + pointY + " ";
            } else if (point.type == FilterType.lowPass) {
                dottedLinePath += "M " + this._editorWidth + " " + pointY + " L " + pointX + " " + pointY + " ";
            }

            if (this._selectedIndex == i && this._mouseOver && !this._mouseDown) {
                this._highlight.setAttribute("cx", String(pointX));
                this._highlight.setAttribute("cy", String(pointY));
                this._highlight.style.display = "";

                if (this.coordText != null) {
                    this.coordText.innerText = "(" + point.freq + ", " + point.gain + ")";
                }
            }
            if ((this._selectedIndex == i || (this._addingPoint && this._mouseDown && i == this._useFilterSettings.controlPointCount - 1)) && (this._mouseOver || this._mouseDown) && !this._deletingPoint) {
                this._label.textContent = (i + 1) + ": " + Config.filterTypeNames[point.type] + (this._larger ? " @" + prettyNumber(point.getHz()) + "Hz" : "");
            }

            if (this._larger) {
                this._indicators[i].style.setProperty("display", "");
                this._indicators[i].setAttribute("x", "" + (pointX));
                this._indicators[i].setAttribute("y", "" + (pointY + 2));
            }
        }
        this._controlPointPath.setAttribute("d", controlPointPath);
        this._dottedLinePath.setAttribute("d", dottedLinePath);
        if (this._addingPoint && !this._mouseDown && this._mouseOver) {
            this._label.textContent = "+ " + Config.filterTypeNames[this._addedType];
        }

        // Hide unused control point labels
        if (this._larger) {
            for (let i: number = this._useFilterSettings.controlPointCount; i < Config.filterMaxPoints; i++) {
                this._indicators[i].style.setProperty("display", "none");
            }
        }

        //let volumeCompensation: number = 1.0;
        const standardSampleRate: number = 44800;
        const filters: FilterCoefficients[] = [];
        for (let i: number = 0; i < this._useFilterSettings.controlPointCount; i++) {
            const point: FilterControlPoint = this._useFilterSettings.controlPoints[i];
            const filter: FilterCoefficients = new FilterCoefficients();
            point.toCoefficients(filter, standardSampleRate);
            filters.push(filter);
            //volumeCompensation *= point.getVolumeCompensationMult();
        }

        const response: FrequencyResponse = new FrequencyResponse();
        let responsePath: string = "M 0 " + this._editorHeight + " ";
        for (let i: number = -1; i <= Config.filterFreqRange; i++) {
            const hz: number = FilterControlPoint.getHzFromSettingValue(i);
            const cornerRadiansPerSample: number = 2.0 * Math.PI * hz / standardSampleRate;
            const real: number = Math.cos(cornerRadiansPerSample);
            const imag: number = Math.sin(cornerRadiansPerSample);

            let linearGain: number = 1.0; //volumeCompensation;
            for (const filter of filters) {
                response.analyzeComplex(filter, real, imag);
                linearGain *= response.magnitude();
            }

            const gainSetting: number = Math.log2(linearGain) / Config.filterGainStep + Config.filterGainCenter;
            const y: number = this._gainToY(gainSetting);
            const x: number = this._freqToX(i);
            responsePath += "L " + prettyNumber(x) + " " + prettyNumber(y) + " ";
        }

        responsePath += "L " + this._editorWidth + " " + this._editorHeight + " L 0 " + this._editorHeight + " z ";
        this._responsePath.setAttribute("d", responsePath);
    }

    // Swap to new filter settings all at once.
    public swapToSettings(settings: FilterSettings, useHistory: boolean = false) {
        if (this._forSong) {
            new ChangeSongFilterSettings(this._doc, settings, this._filterSettings, this._subFilters, this._doc.song.eqSubFilters);
        } else {
            const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
            new ChangeFilterSettings(this._doc, settings, this._filterSettings, this._useNoteFilter, this._subFilters, this._useNoteFilter ? instrument.noteSubFilters : instrument.eqSubFilters);
        }
        this._filterSettings = settings;
        this._subFilters[this._subfilterIndex] = settings;
        if (useHistory && this._larger) {
            this.selfUndoSettings.length = this.selfUndoHistoryPos + 1;
            this.selfUndoSettings.push(JSON.stringify((this._filterSettings.toJsonObject())));
            this.selfUndoHistoryPos++;
        }
        this._useFilterSettings = this._filterSettings;
        this._updatePath();
    }

    // Save settings on prompt close (record a change from first settings to newest)
    public saveSettings() {
        let firstFilter: FilterSettings = new FilterSettings;
        const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
        firstFilter.fromJsonObject(JSON.parse(String(this.selfUndoSettings[0])));
        if (this._forSong) {
            this._doc.record(new ChangeSongFilterSettings(this._doc, this._subFilters[0], firstFilter, this._subFilters, this._doc.song.eqSubFilters), true);
        } else {
            this._doc.record(new ChangeFilterSettings(this._doc, this._subFilters[0], firstFilter, this._useNoteFilter, this._subFilters, this._useNoteFilter ? instrument.noteSubFilters : instrument.eqSubFilters), true);
        }    }

    // Self-undo history management
    // Returns the subfilter index to swap to, if any
    public undo(): number {
        if (this.selfUndoHistoryPos > 0) {
            this.selfUndoHistoryPos--;
            // Jump back and load latest state of this subfilter. Also save subfilter settings for current index
            if (this.selfUndoSettings[this.selfUndoHistoryPos + 1] != null && this.selfUndoSettings[this.selfUndoHistoryPos + 1].startsWith("jmp")) {
                let str: String = this.selfUndoSettings[this.selfUndoHistoryPos + 1];
                let jumpIndex = +str.substring(3, str.indexOf("|"));
                this.swapToSubfilter(this._subfilterIndex, jumpIndex);
                return jumpIndex;
                // Jumping to FIRST state of this subfilter
            } else if (this.selfUndoSettings[this.selfUndoHistoryPos].startsWith("jmp")) {
                let savedFilter: FilterSettings = new FilterSettings();
                let str: String = this.selfUndoSettings[this.selfUndoHistoryPos];
                savedFilter.fromJsonObject(JSON.parse(str.substring(str.indexOf(":") + 1)));
                this.swapToSettings(savedFilter, false);
            } else {
                let savedFilter: FilterSettings = new FilterSettings();
                savedFilter.fromJsonObject(JSON.parse(String(this.selfUndoSettings[this.selfUndoHistoryPos])));
                this.swapToSettings(savedFilter, false);
            }
        }
        return -1;
    }

    // Returns the subfilter index to swap to, if any
    public redo(): number {
        if (this.selfUndoHistoryPos < this.selfUndoSettings.length - 1) {
            this.selfUndoHistoryPos++;
            // Check if next index in undo queue is a command to jump to a new filter index
            if (this.selfUndoSettings[this.selfUndoHistoryPos].startsWith("jmp")) {
                let str: String = this.selfUndoSettings[this.selfUndoHistoryPos];
                let jumpIndex = +str.substring(str.indexOf("|") + 1, str.indexOf(":"));
                this.swapToSubfilter(this._subfilterIndex, jumpIndex, false);
                return jumpIndex;
            } else {
                let savedFilter: FilterSettings = new FilterSettings();
                savedFilter.fromJsonObject(JSON.parse(String(this.selfUndoSettings[this.selfUndoHistoryPos])));
                this.swapToSettings(savedFilter, false);
            }
        }
        return -1;

    }

    public resetToInitial() {
        this.selfUndoHistoryPos = 1;
        this.undo();
    }

    public swapSubfilterIndices(newIndex: number) {
        if (this._selectedIndex == -1)
            return;

        if (newIndex >= this._useFilterSettings.controlPointCount)
            return;

        let tmp: FilterControlPoint = this._useFilterSettings.controlPoints[this._selectedIndex];
        this._useFilterSettings.controlPoints[this._selectedIndex] = this._useFilterSettings.controlPoints[newIndex];
        this._useFilterSettings.controlPoints[newIndex] = tmp;

        this.render();
    }

    public swapToSubfilter(oldIndex: number, newIndex: number, useHistory: boolean = false) {
        if (oldIndex != newIndex) {
            // Save current subfilter
            let currFilter: FilterSettings = new FilterSettings();
            currFilter.fromJsonObject(this._filterSettings.toJsonObject());
            this._subFilters[oldIndex] = currFilter;

            // Copy main filter at this time
            if (this._subFilters[newIndex] == undefined) {
                let parsedFilter: FilterSettings = new FilterSettings();
                parsedFilter.fromJsonObject(this._subFilters[0].toJsonObject());
                this._subFilters[newIndex] = parsedFilter;
            }

            // Record the swap in undo history
            if (useHistory) {
                this.selfUndoSettings.length = this.selfUndoHistoryPos + 1;
                // Swap from|to:filterInitSettings
                this.selfUndoSettings.push("jmp" + oldIndex + "|" + newIndex + ":" + JSON.stringify(this._subFilters[newIndex].toJsonObject()));
                this.selfUndoHistoryPos++;
            }

            this._subfilterIndex = newIndex;
            // Never use history here since the swap action is itself history-generating
            this.swapToSettings(this._subFilters[newIndex], false);
        }

    }

    private _getTargetFilterSettingsForSong(song: Song): FilterSettings {
        // TODO: Re-compute default point freqs/gains only when needed
            let targetSettings: FilterSettings = song.tmpEqFilterStart!;
        if (targetSettings == null) targetSettings = song.eqFilter;

        return targetSettings;
    }

    private _getTargetFilterSettings(instrument: Instrument): FilterSettings {
        // TODO: Re-compute default point freqs/gains only when needed
        let targetSettings: FilterSettings = (this._useNoteFilter) ? instrument.tmpNoteFilterStart! : instrument.tmpEqFilterStart!;
        if (targetSettings == null) targetSettings = (this._useNoteFilter) ? instrument.noteFilter : instrument.eqFilter;

        return targetSettings;
    }

    public render(activeMods: boolean = false, forceModRender: boolean = false): void {
        this._writingMods = forceModRender && this._mouseDown;
        const instrument: Instrument = this._doc.song.channels[this._doc.channel].instruments[this._doc.getCurrentInstrument()];
        const filterSettings: FilterSettings = this._forSong ? this._doc.song.eqFilter : (this._useNoteFilter ? instrument.noteFilter : instrument.eqFilter);
        let displayMods: boolean = (activeMods && !this._larger && (forceModRender || (!this._mouseOver && !this._mouseDragging && !this._mouseDown)) && this._doc.synth.playing);
        if (displayMods)
            this._controlPointPath.style.setProperty("fill", `${ColorConfig.overwritingModSlider}`);
        else if (!this._larger)
            this._controlPointPath.style.setProperty("fill", "currentColor");

        if (this._useFilterSettings != filterSettings && !this._writingMods) {
            this._dragChange = null;
            this._mouseDown = false;
        }
        this._filterSettings = filterSettings;

        // If modulators are active, show synth's current filter point settings instead of real points.
        // Will auto update, but if the user is writing directly to mod values then the writing point will be
        // forcibly maintained at the cursor position.
        if (displayMods) {
            this._useFilterSettings = this._forSong ? this._getTargetFilterSettingsForSong(this._doc.song) : this._getTargetFilterSettings(instrument);

            if (this._writingMods)
                this._whenCursorMoved();
        } else {
            this._useFilterSettings = filterSettings;
        }

        if (!this._mouseDown) this._updateCursor();

        let pointTypes: number = 0;
        let pointFreqs: number = 0;
        let pointGains: number = 0;
        for (let i: number = 0; i < this._useFilterSettings.controlPointCount; i++) {
            const point: FilterControlPoint = this._useFilterSettings.controlPoints[i];
            pointTypes = pointTypes * FilterType.length + point.type;
            pointFreqs = pointFreqs * Config.filterFreqRange + point.freq;
            pointGains = pointGains * Config.filterGainRange + point.gain;
        }
        if (this._renderedSelectedIndex != this._selectedIndex ||
            this._renderedPointCount != this._useFilterSettings.controlPointCount ||
            this._renderedPointTypes != pointTypes ||
            this._renderedPointFreqs != pointFreqs ||
            this._renderedPointGains != pointGains) {
            this._renderedSelectedIndex = this._selectedIndex;
            this._renderedPointCount = this._useFilterSettings.controlPointCount;
            this._renderedPointTypes = pointTypes;
            this._renderedPointFreqs = pointFreqs;
            this._renderedPointGains = pointGains;
            this._updatePath();
        }

        /*
        if (this._renderedKey != this._doc.song.key) {
            this._renderedKey = this._doc.song.key;
            const tonicHz: number = Instrument.frequencyFromPitch(Config.keys[this._doc.song.key].basePitch);
            const x: number = this._freqToX(FilterControlPoint.getSettingValueFromHz(tonicHz));
            this._octaves.setAttribute("x", String(x));
        }
        */
    }
}