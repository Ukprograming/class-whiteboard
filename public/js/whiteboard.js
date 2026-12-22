// whiteboard.js
// 無限ホワイトボード + ベクター手書き + テキスト / 付箋 / 図形
// 選択ツールでオブジェクト移動・リサイズ + キャンバス上でテキスト編集 + テキスト書式変更
// 手書きは strokeCanvas レイヤーで管理（消しゴムは手書きのみ影響）

import { recognizeShape, curvePoint, setCurveRange } from "./shape-recognition.mjs?v=20260924c";
import { LaserTrail } from "./laser-trail.js?v=20260922";
import { STAMP_PRESETS, drawStamp, recordStampUse } from "./stamps.js?v=png-reaction-stamps-20260824&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&stamp-refresh=20260924";
import { assertMediaSize } from "./media-limits.mjs?v=media-upload-20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { formatTextCount } from "./text-count.mjs?v=word-count-20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { strokeIntersectsPath } from "./stroke-hit-test.mjs?v=eraser-hit-20260825&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import {
  clampTimerSeconds,
  formatTimerSeconds,
  getTimerRemainingSeconds,
  normalizeTimerFields
} from "./timer-utils.mjs?v=timer-tool-20260826&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import {
  buildYouTubeEmbedUrl,
  parseYouTubeUrl
} from "./youtube-utils.mjs?v=youtube-embed-20260831b&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { normalizeHttpUrl, openHttpUrl } from "./link-url-utils.mjs?v=link-safety-20260912&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";

// 画像保存時の軽量化パラメータ
const MAX_IMAGE_EXPORT_SIZE = 2048;   // 画像の長辺は最大 2048px に縮小
const IMAGE_EXPORT_QUALITY = 0.95;   // JPEG 品質（0〜1）
const PDF_DISPLAY_SCALE = 1.5;
const PDF_RENDER_SCALE = 2.5;
const PDF_EXPORT_MAX_SIZE = 2048;
const PDF_WEBP_QUALITY = 0.9;

const BUTTON_ZOOM_STEP_PERCENT = 10;
const WHEEL_ZOOM_FACTOR = 1.05;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 5;
const PINCH_SENSITIVITY = 0.65;

const SHAPE_KINDS = new Set([
  "line", "arrow", "double-arrow", "triangle", "rect", "rounded-rect",
  "ellipse", "diamond", "parallelogram", "trapezoid", "pentagon",
  "hexagon", "star", "tri-prism", "rect-prism", "cylinder", "parabola", "sine"
]);
const FILLABLE_SHAPE_KINDS = new Set(
  Array.from(SHAPE_KINDS).filter(kind => !["line", "arrow", "double-arrow", "parabola", "sine"].includes(kind))
);

export class Whiteboard {
  constructor({ canvas, allowYouTubePlayback = true, allowVideoPlayback = true, preview = false }) {
    this.preview = preview;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this._eventDisposers = [];
    this._destroyed = false;
    this.allowYouTubePlayback = allowYouTubePlayback !== false;
    this.allowVideoPlayback = allowVideoPlayback !== false;
    this.activeYouTubePlayer = null;
    this.youtubePlayerLayer = null;
    this.activeVideoPlayer = null;
    this.videoPlayerLayer = null;

    // 手書き専用レイヤー
    this.strokeCanvas = document.createElement("canvas");
    this.strokeCtx = this.strokeCanvas.getContext("2d");

    // デバイスピクセル比
    this.dpr = window.devicePixelRatio || 1;

    // 背景（PDF / 画像）
    this.bgCanvas = document.createElement("canvas");
    this.bgCtx = this.bgCanvas.getContext("2d");

    // ★ 初期は背景なしにする（サイズ 0 にしておく）
    this.bgCanvas.width = 0;
    this.bgCanvas.height = 0;
    this.backgroundAsset = null;
    this._assetObjectUrls = new Set();
    this._backgroundLoadPromise = Promise.resolve();

    // 手書きストローク
    // stroke: { type:'pen'|'highlighter'|'eraser', color, width, points:[{x,y}], groupId?, locked? }
    this.strokes = [];
    // ★ 追加：ストローク用のIDカウンタ（削除同期のため）
    this.nextStrokeId = 1;
    // ベクターオブジェクト（テキスト / 付箋 / 図形 / 表 / 画像 / 動画 / リンク / スタンプ）
    // object: { id, kind:'text'|'sticky'|'rect'|'ellipse'|'image'|'video'|'link'|'stamp'|'line'|'arrow'|'double-arrow'|'triangle'|'tri-prism'|'rect-prism'|'cylinder',
    //           x,y,width,height,stroke,strokeWidth,fill,points?,depth?, groupId?, locked? }
    this.objects = [];
    this.nextObjectId = 1;
    this.changeRevision = 0;
    this.savedRevision = 0;

    // 操作履歴（Undo / Redo 用）
    this.history = [];
    this.redoHistory = [];

    // 表示（ズーム＆パン）
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.fittedScale = null;
    this.hasManualView = false;
    this.fitOnResize = false;
    this.touchInput = false;

    // ペン・ツール
    this.tool = "pen";
    this.penColor = "#000000";
    this.penWidth = 3;
    this.highlighterColor = "rgba(250, 204, 21, 0.55)";
    this.highlighterWidth = 30;
    this.laserColor = "#ef4444";
    this.laserWidth = 3;
    this.laserTrail = new LaserTrail(this);
    this.eraserWidth = 24;

    // ★ 図形ツール用：現在選択中の図形タイプ
    // line, arrow, double-arrow, triangle, rect, ellipse, tri-prism, rect-prism, cylinder
    this.currentShapeType = "auto";
    this.shapeDefaults = {
      stroke: "#111827",
      fill: "transparent",
      strokeWidth: 3,
      depthRatio: 0.24
    };
    this.stickyColor = "#FEF3C7";
    this.tableDefaults = {
      fill: "#ffffff",
      fontSize: 16,
      fontFamily: 'Meiryo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      bold: false,
      textColor: "#111827",
      textAlign: "left",
      border: { color: "#111827", width: 2, style: "solid" }
    };

    // タイマーは終了予定時刻だけを共有し、表示は各端末で再計算する。
    this._timerTickTimeout = null;
    this._timerAlarmNextAt = new Map();
    this._timerAlarmPlayed = new Set();
    this._timerAudioContext = null;

    // 状態フラグ
    this.isDrawingStroke = false;
    this.currentStroke = null;

    this.isDrawingShape = false;
    this.shapeStartX = 0;
    this.shapeStartY = 0;
    this.shapeDraft = null;

    this.isPanning = false;
    this.lastPanScreenX = 0;
    this.lastPanScreenY = 0;

    this.isErasingTeacher = false;  // 既にどこかで使っているならここで初期化
    this.isErasingStroke = false;   // 一般用（手書きストローク用）消しゴム
    this.lastEraserPoint = null;

    // 選択状態（オブジェクト＋ストローク、複数選択対応）
    this.selectedObj = null;          // テキスト設定用の代表オブジェクト
    this.multiSelectedObjects = [];   // 図形・テキストなど
    this.selectedStroke = null;       // 代表ストローク
    this.multiSelectedStrokes = [];   // 複数ストローク選択

    this.isDraggingObj = false;
    this.isResizingObj = false;
    this.resizeHandle = null; // 'nw','ne','se','sw', 'p0','p1','p2' (三角形頂点)
    this.dragStart = null;    // ドラッグ／リサイズ開始時の状態
    this.handleRects = [];    // 画面上のハンドルの当たり判定用
    this.tableControlRects = [];
    this.selectedTableCell = null; // { row, col }
    this.selectedTableRange = null; // { objectId, anchorRow, anchorCol, focusRow, focusCol }
    this.isSelectingTableCells = false;
    this.tableCellSelectionObject = null;
    this.isResizingTableCells = false;
    this.tableCellResizeStart = null;
    this.lastTableTap = null;
    this.pendingTableTouchTap = null;

    // ボックス選択（ドラッグで四角を描いて複数選択）
    this.isBoxSelecting = false;
    this.selectionBoxStart = null; // { x, y } ワールド座標
    this.selectionBoxEnd = null;

    // ピンチズーム / 2本指パン用
    this.pinch = null;
    this.viewFrame = null;

    // テキスト編集用オーバーレイ
    this.textEditor = preview ? null : this._createTextEditor();
    this.editingObj = null; // 編集中の text オブジェクト
    this.editingTableCell = null;
    this.youtubePlayerLayer = this._createYouTubePlayerLayer();
    this.videoPlayerLayer = this._createVideoPlayerLayer();

    // ★ 追加：テキストのデフォルトスタイル
    this.textDefaults = {
      fontSize: 16,
      fontFamily: 'Meiryo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      bold: false,
      color: "#111827", // 文字色
      align: "left",    // "left" | "center" | "right"
      writingMode: "horizontal-tb",
      borderVisible: false,
      borderColor: "#111827",
      borderWidth: 2,
      borderStyle: "solid"
    };

    // ★ 外部連携用コールバック
    this.onSelectionChange = null;
    this.onToolChange = null; // (tool) => {}
    this.onRequestToolSettings = null; // (tool) => {}

    // ★ スタンプ関連
    this.currentStampType = null; // 例: "star-yellow"
    this.stampPresets = STAMP_PRESETS;

    // ★ グリッド表示フラグ
    this.showGrid = true;
    this.backgroundStyle = "grid";

    // ★ 追加：未保存フラグ & コールバック
    this.isBoardDirty = false;      // 未保存の変更があるか？
    this.onDirtyChange = null;      // (isDirty:boolean) => void

    if (!preview) this._attachEvents();

    // ★ 保留中のオブジェクト（教員からの書き込みプレビュー用）
    this.pendingData = null; // { strokes: [], objects: [] }

    // ★ 外部連携用コールバック
    // Page state is stored independently; the drawing arrays remain the active page.
    this.pages = [{ id: "page-1", name: "ページ 1", boardData: null }];
    this.activePageId = "page-1";
    this._pageCounter = 1;
    this.onPagesChange = null;

    // Attach the active page to every outbound realtime action.
    this._onAction = null;
    Object.defineProperty(this, "onAction", {
      configurable: true,
      get: () => this._onAction,
      set: handler => {
        this._onAction = typeof handler === "function"
          ? action => handler({ ...this._prepareRealtimeAction(action), pageId: action?.pageId || this.activePageId })
          : null;
      }
    });

    this.render();
  }

  _listen(target, type, handler, options) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, handler, options);
    this._eventDisposers.push(() => {
      target.removeEventListener(type, handler, options);
    });
  }

  _prepareRealtimeAction(action) {
    const object = action?.object;
    if (!object || !["image", "video", "audio"].includes(object.kind)) return action;
    // New media must travel through the asset-backed snapshot route. DOM
    // elements and blob URLs are local to this document, not wire data.
    if (action.type === "object") return { type: "refresh" };
    if (action.type !== "modify") return action;
    const portable = { ...object };
    for (const key of ["image", "imageObjectUrl", "videoObjectUrl", "videoElement", "cachedImageDataUrl"]) {
      delete portable[key];
    }
    return { ...action, object: portable };
  }

  destroy() {
    this.laserTrail?.clear();
    if (this._destroyed) return;
    this._destroyed = true;
    this._clearTextEditSync();

    for (const dispose of this._eventDisposers.splice(0)) {
      dispose();
    }

    this.isDrawingStroke = false;
    this.currentStroke = null;
    this.isDrawingShape = false;
    this.isPanning = false;
    this.pinch = null;
    if (this.viewFrame != null) cancelAnimationFrame(this.viewFrame);
    this.isSelectingTableCells = false;
    this.tableCellSelectionObject = null;
    this.isResizingTableCells = false;
    this.tableCellResizeStart = null;
    this.pendingTableTouchTap = null;
    this._onAction = null;
    this.onSelectionChange = null;
    this.onToolChange = null;
    this.onRequestToolSettings = null;
    this.onDirtyChange = null;
    this.onPagesChange = null;
    if (this._timerTickTimeout != null) {
      clearTimeout(this._timerTickTimeout);
      this._timerTickTimeout = null;
    }
    if (this._timerAudioContext?.close) {
      this._timerAudioContext.close().catch(() => {});
    }
    this._timerAudioContext = null;
    this._timerAlarmNextAt.clear();
    this._timerAlarmPlayed.clear();

    if (this.textEditor?.parentElement) {
      this.textEditor.remove();
    }
    this.textEditor = null;
    this.textCountLabel?.remove();
    this.textCountLabel = null;
    this.editingObj = null;
    this.closeYouTubePlayer();
    this.youtubePlayerLayer?.remove();
    this.youtubePlayerLayer = null;
    this.closeVideoPlayer();
    this.videoPlayerLayer?.remove();
    this.videoPlayerLayer = null;
    this._releaseAssetObjectUrls();
  }

  _newAssetKey() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `asset-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  _newEntityId(kind = "item") {
    if (globalThis.crypto?.randomUUID) return `${kind}-${globalThis.crypto.randomUUID()}`;
    return `${kind}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  _collectAssetObjectUrls(data) {
    const objectUrls = new Set();
    const pages = Array.isArray(data?.pages) && data.pages.length
      ? data.pages.map(page => page?.boardData)
      : [data];
    for (const pageData of pages) {
      if (!pageData) continue;
      const backgroundUrl = pageData.background?.objectUrl;
      if (typeof backgroundUrl === "string" && backgroundUrl.startsWith("blob:")) {
        objectUrls.add(backgroundUrl);
      }
      for (const object of pageData.objects || []) {
        const mediaUrl = object?.imageObjectUrl || object?.videoObjectUrl;
        if (typeof mediaUrl === "string" && mediaUrl.startsWith("blob:")) {
          objectUrls.add(mediaUrl);
        }
      }
    }
    return objectUrls;
  }

  _releaseAssetObjectUrls(exceptUrls = new Set()) {
    const retainedUrls = new Set();
    for (const url of this._assetObjectUrls || []) {
      if (exceptUrls.has(url)) {
        retainedUrls.add(url);
        continue;
      }
      try {
        URL.revokeObjectURL(url);
      } catch (error) {
        console.warn("Failed to release a board asset URL.", error);
      }
    }
    this._assetObjectUrls = retainedUrls;
  }

  _registerAssetObjectUrls(data) {
    const pages = Array.isArray(data?.pages) && data.pages.length
      ? data.pages.map(page => page?.boardData)
      : [data];
    for (const pageData of pages) {
      if (!pageData) continue;
      const backgroundUrl = pageData.background?.objectUrl;
      if (typeof backgroundUrl === "string" && backgroundUrl.startsWith("blob:")) {
        this._assetObjectUrls.add(backgroundUrl);
      }
      for (const object of pageData.objects || []) {
        const mediaUrl = object?.imageObjectUrl || object?.videoObjectUrl;
        if (typeof mediaUrl === "string" && mediaUrl.startsWith("blob:")) {
          this._assetObjectUrls.add(mediaUrl);
        }
      }
    }
  }

  _ensureBoardAssetKeys(data) {
    const pages = Array.isArray(data?.pages) && data.pages.length
      ? data.pages.map(page => page?.boardData)
      : [data];
    for (const pageData of pages) {
      if (!pageData) continue;
      if (pageData.background && !pageData.background.assetKey) {
        pageData.background.assetKey = this._newAssetKey();
      }
      for (const object of pageData.objects || []) {
        if (["image", "video", "audio"].includes(object?.kind) && !object.assetKey) {
          object.assetKey = this._newAssetKey();
        }
      }
    }
  }

  _applyAssetReferenceToRecord(record, reference, embeddedField) {
    if (!record || !reference) return;
    record.assetKey = reference.assetKey;
    record.assetPath = reference.assetPath;
    record.assetMimeType = reference.assetMimeType || record.assetMimeType || "";
    record.assetSizeBytes = reference.assetSizeBytes || record.assetSizeBytes || 0;
    if (reference.imageWidth) record.imageWidth = reference.imageWidth;
    if (reference.imageHeight) record.imageHeight = reference.imageHeight;
    if (reference.videoWidth) record.videoWidth = reference.videoWidth;
    if (reference.videoHeight) record.videoHeight = reference.videoHeight;
    delete record[embeddedField];
    if (reference.imageObjectUrl) record.imageObjectUrl = reference.imageObjectUrl;
    if (reference.videoObjectUrl) record.videoObjectUrl = reference.videoObjectUrl;
    if (reference.objectUrl) record.objectUrl = reference.objectUrl;
  }

  applyAssetReferences(references) {
    const map = new Map(
      (references || [])
        .filter(reference => reference?.assetKey && reference?.assetPath)
        .map(reference => [reference.assetKey, reference])
    );
    if (!map.size) return;

    for (const reference of map.values()) {
      const objectUrl = reference.imageObjectUrl || reference.videoObjectUrl || reference.objectUrl;
      if (typeof objectUrl === "string" && objectUrl.startsWith("blob:")) {
        this._assetObjectUrls.add(objectUrl);
      }
    }

    this._syncActivePage();

    for (const object of this.objects || []) {
      if (object?.kind === "image") {
        this._applyAssetReferenceToRecord(object, map.get(object.assetKey), "imageDataUrl");
      } else if (object?.kind === "video" || object?.kind === "audio") {
        this._applyAssetReferenceToRecord(object, map.get(object.assetKey), "videoDataUrl");
      }
    }
    if (this.backgroundAsset?.assetKey) {
      const reference = map.get(this.backgroundAsset.assetKey);
      if (reference) {
        this.backgroundAsset = { ...this.backgroundAsset, ...reference };
      }
    }

    for (const page of this.pages || []) {
      const pageData = page?.boardData;
      if (!pageData) continue;
      for (const object of pageData.objects || []) {
        if (object?.kind === "image") {
          this._applyAssetReferenceToRecord(object, map.get(object.assetKey), "imageDataUrl");
        } else if (object?.kind === "video" || object?.kind === "audio") {
          this._applyAssetReferenceToRecord(object, map.get(object.assetKey), "videoDataUrl");
        }
      }
      const background = pageData.background;
      if (background?.assetKey) {
        this._applyAssetReferenceToRecord(background, map.get(background.assetKey), "dataUrl");
      }
    }
  }

  async waitForAssets() {
    const waits = [this._backgroundLoadPromise];
    for (const object of this.objects || []) {
      const image = object?.kind === "image" ? object.image : null;
      if (!image || this._isImageSourceReady(image)) continue;
      waits.push(new Promise(resolve => {
        image.addEventListener("load", resolve, { once: true });
        image.addEventListener("error", resolve, { once: true });
      }));
    }
    const timeout = new Promise(resolve => setTimeout(resolve, 10000));
    await Promise.race([Promise.allSettled(waits), timeout]);
    this.render();
  }

  _isImageSourceReady(source) {
    if (!source) return false;
    if (typeof source.complete === "boolean") {
      return source.complete && source.naturalWidth > 0 && source.naturalHeight > 0;
    }
    return Number(source.width) > 0 && Number(source.height) > 0;
  }

  // ★ グリッド表示切り替え
  setShowGrid(visible) {
    // Monitoring can hide the background temporarily (notebook mode) without
    // replacing the page's saved grid/ruled/blank preference.
    this._hidePagePattern = !visible;
    this.showGrid = !!visible && this.backgroundStyle !== "blank";
    this.onBackgroundStyleChange?.(this.backgroundStyle);
    this.render();
  }

  setBackgroundStyle(style) {
    if (!["grid", "ruled", "blank"].includes(style) || style === this.backgroundStyle) return;
    this.backgroundStyle = style;
    this.showGrid = style !== "blank";
    this._markDirty();
    this.onBackgroundStyleChange?.(style);
    this.render();
    this.onAction?.({ type: "refresh" });
  }

  _notifyHistoryChange() {
    this.onHistoryChange?.({
      canUndo: (this.history?.length || 0) > 0,
      canRedo: (this.redoHistory?.length || 0) > 0
    });
  }

  _markDirty({ preserveRedo = false } = {}) {
    if (!preserveRedo) this.redoHistory = [];
    this._notifyHistoryChange();
    this.changeRevision += 1;
    if (!this.isBoardDirty) {
      this.isBoardDirty = true;
      if (this.onDirtyChange) {
        this.onDirtyChange(true);
      }
    }
  }

  // ★ 追加：外部から「保存済み」にリセットするためのメソッド
  markSaved(revision = this.changeRevision) {
    if (revision !== this.changeRevision) return false;
    this.savedRevision = revision;
    if (this.isBoardDirty) {
      this.isBoardDirty = false;
      if (this.onDirtyChange) {
        this.onDirtyChange(false);
      }
    }
    return true;
  }

  // （必要ならゲッターも）
  isDirty() {
    return this.isBoardDirty;
  }

  getRevision() {
    return this.changeRevision;
  }

  // ★ 修正：resize は CSS ピクセルを受け取り、内部で dpr を掛ける
  resize(width, height) {
    if (this.hasManualView && this.viewSize && width > 0 && height > 0) {
      this.offsetX += (width - this.viewSize.width) / 2;
      this.offsetY += (height - this.viewSize.height) / 2;
    }
    if (width > 0 && height > 0) this.viewSize = { width, height };
    const dpr = this.preview ? this.dpr : window.devicePixelRatio || 1;
    this.dpr = dpr;

    // 内部解像度（デバイスピクセル）
    this.canvas.width = width * dpr;
    this.canvas.height = height * dpr;

    // 見た目サイズ（CSS ピクセル）
    this.canvas.style.width = width + "px";
    this.canvas.style.height = height + "px";

    // ストローク用キャンバスも同じ解像度に
    if (this.strokeCanvas) {
      this.strokeCanvas.width = width * dpr;
      this.strokeCanvas.height = height * dpr;
    }

    this._positionActiveEditor();
    this.render();
  }

  // ====== 公開 API ======

  setTeacherMode(enabled) {
    this.isTeacherMode = !!enabled;
  }

  _newPageId() {
    this._pageCounter += 1;
    return this._newEntityId("page");
  }

  _blankPageData() {
    return {
      version: 3,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      nextObjectId: 1,
      strokes: [],
      objects: [],
      background: null
    };
  }

  newBoard(options = {}) {
    const { emit = true } = options;
    const firstPage = {
      id: "page-1",
      name: "ページ 1",
      boardData: this._blankPageData()
    };
    this.importBoardData({
      version: 3,
      activePageId: firstPage.id,
      pages: [firstPage]
    });
    if (emit && this.onAction) this.onAction({ type: "refresh" });
  }

  _syncActivePage() {
    const page = this.pages.find(item => item.id === this.activePageId);
    if (page) page.boardData = this._exportSinglePageData();
  }

  _notifyPages() {
    if (!this.onPagesChange) return;
    this.onPagesChange({
      pages: this.pages.map(page => ({ id: page.id, name: page.name })),
      activePageId: this.activePageId
    });
  }

  getPages() {
    return this.pages.map(page => ({ id: page.id, name: page.name }));
  }

  addPage(name = "", options = {}) {
    const { id = this._newPageId(), emit = true } = options;
    if (this.pages.some(page => page.id === id)) return;
    this._syncActivePage();
    const page = {
      id,
      name: String(name || `ページ ${this.pages.length + 1}`).trim() || `ページ ${this.pages.length + 1}`,
      boardData: this._blankPageData()
    };
    this.pages.push(page);
    this.activePageId = id;
    this._importSinglePageData(page.boardData, { preserveDirty: true });
    this._markDirty();
    this._notifyPages();
    if (emit && this.onAction) this.onAction({ type: "page-add", page });
  }

  renamePage(id, name, options = {}) {
    const page = this.pages.find(item => item.id === id);
    if (!page) return;
    const nextName = String(name || "").trim() || `ページ ${this.pages.indexOf(page) + 1}`;
    if (page.name === nextName) return;
    page.name = nextName;
    this._markDirty();
    this._notifyPages();
    if (options.emit !== false && this.onAction) {
      this.onAction({ type: "page-rename", pageId: id, name: nextName });
    }
  }

  selectPage(id, options = {}) {
    const page = this.pages.find(item => item.id === id);
    if (!page || id === this.activePageId) return;
    this._syncActivePage();
    const wasDirty = this.isBoardDirty;
    this.activePageId = id;
    this._importSinglePageData(page.boardData || this._blankPageData(), { preserveDirty: true });
    if (options.markDirty !== false) this._markDirty();
    else if (!wasDirty) this.markSaved();
    this._notifyPages();
    if (options.emit !== false && this.onAction) this.onAction({ type: "page-select", pageId: id });
  }

  deletePage(id, options = {}) {
    if (this.pages.length <= 1) return;
    const index = this.pages.findIndex(page => page.id === id);
    if (index < 0) return;
    this._syncActivePage();
    this.pages.splice(index, 1);
    if (this.activePageId === id) {
      const next = this.pages[Math.max(0, index - 1)];
      this.activePageId = next.id;
      this._importSinglePageData(next.boardData || this._blankPageData(), { preserveDirty: true });
    }
    this._markDirty();
    this._notifyPages();
    if (options.emit !== false && this.onAction) this.onAction({ type: "page-delete", pageId: id });
  }

  async capturePageCanvases(allPages = false) {
    this._syncActivePage();
    const originalId = this.activePageId;
    const targetIds = allPages ? this.pages.map(page => page.id) : [originalId];
    const captures = [];

    for (const pageId of targetIds) {
      if (pageId !== this.activePageId) {
        this.selectPage(pageId, { emit: false, markDirty: false });
      }
      await this.waitForAssets();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const copy = document.createElement("canvas");
      copy.width = this.canvas.width;
      copy.height = this.canvas.height;
      copy.getContext("2d").drawImage(this.canvas, 0, 0);
      const page = this.pages.find(item => item.id === pageId);
      captures.push({ id: pageId, name: page?.name || "ページ", canvas: copy });
    }

    if (this.activePageId !== originalId) {
      this.selectPage(originalId, { emit: false, markDirty: false });
    }
    return captures;
  }

  // 閲覧用の複製と区別し、生徒の原本に受け取った添削だけを未保存にする。
  applyAction(action, { markDirty = false } = {}) {
    if (!action) return;
    this.redoHistory = [];
    this._notifyHistoryChange();

    if (action.type === "page-add" && action.page?.id) {
      this.addPage(action.page.name, { id: action.page.id, emit: false });
      return;
    }
    if (action.type === "page-rename") {
      this.renamePage(action.pageId, action.name, { emit: false });
      return;
    }
    if (action.type === "page-select") {
      this.selectPage(action.pageId, { emit: false, markDirty: false });
      return;
    }
    if (action.type === "page-delete") {
      this.deletePage(action.pageId, { emit: false });
      return;
    }
    if (action.pageId && action.pageId !== this.activePageId) {
      this.selectPage(action.pageId, { emit: false, markDirty: false });
    }

    let changed = false;
    if (action.type === "stroke") {
      // ストローク追加
      if (action.stroke) {
        const stroke = { ...action.stroke };

        // 受信したストロークにもIDをちゃんと振る
        if (stroke.id == null) {
          stroke.id = this._newEntityId("stroke");
        } else if (typeof stroke.id === "number" && stroke.id >= this.nextStrokeId) {
          this.nextStrokeId = stroke.id + 1;
        }

        const existingIndex = this.strokes.findIndex(item => item.id === stroke.id);
        if (existingIndex >= 0) this.strokes[existingIndex] = stroke;
        else this.strokes.push(stroke);
        changed = true;
      }

    } else if (action.type === "object") {
      // オブジェクト追加
      if (action.object) {
        const obj = { ...action.object };
        if (obj.kind === "timer") Object.assign(obj, normalizeTimerFields(obj));
        if (obj.kind === "table") this._normalizeTableObject(obj);
        if (obj.kind === "youtube") this._normalizeYouTubeObject(obj);
        if (obj.kind === "video" || obj.kind === "audio") this._normalizeVideoObject(obj);
        const existingIndex = this.objects.findIndex(o => o.id === obj.id);
        if (existingIndex >= 0) {
          this.objects[existingIndex] = obj;
        } else {
          this.objects.push(obj);
        }
        if (obj.kind === "timer" && obj.timerAlarmActive) this._showTimerAlarm(obj);
        if (obj.kind === "timer") this._ensureTimerTicker();
        changed = true;
      }

    } else if (action.type === "modify") {
      // オブジェクト変更
      if (action.object) {
        const obj = { ...action.object };
        if (obj.kind === "timer") Object.assign(obj, normalizeTimerFields(obj));
        if (obj.kind === "table") this._normalizeTableObject(obj);
        if (obj.kind === "youtube") this._normalizeYouTubeObject(obj);
        const idx = this.objects.findIndex(o => o.id === obj.id);
        if (idx >= 0) {
          if (obj.kind === "image") {
            const current = this.objects[idx];
            if (current.assetKey && obj.assetKey && current.assetKey !== obj.assetKey) return;
            // Geometry changes retain the receiver's own decoded image.
            for (const key of ["image", "imageObjectUrl", "assetPath", "cachedImageDataUrl"]) {
              if (current[key] != null) obj[key] = current[key];
            }
          }
          if (obj.kind === "video" || obj.kind === "audio") {
            const current = this.objects[idx];
            if (current?.assetKey && current.assetKey === obj.assetKey && current.videoObjectUrl) {
              obj.videoObjectUrl = current.videoObjectUrl;
            }
            this._normalizeVideoObject(obj);
          }
          const previousState = this.objects[idx]?.timerState;
          this.objects[idx] = obj;
          if (obj.kind === "timer") {
            if (obj.timerAlarmActive || (obj.timerState === "finished" && previousState !== "finished")) {
              this._showTimerAlarm(obj);
            } else {
              this._stopTimerAlarm(obj);
            }
          }
          if (obj.kind === "timer") this._ensureTimerTicker();
          changed = true;
        }
      }

    } else if (action.type === "delete") {
      // オブジェクト削除
      if (action.objectId != null) {
        const count = this.objects.length;
        this.objects = this.objects.filter(o => o.id !== action.objectId);
        changed = this.objects.length !== count;
      }

      // ★ 追加：教員モードの消しゴムで消したストロークを同期
    } else if (action.type === "delete-stroke") {
      if (action.strokeId != null) {
        const count = this.strokes.length;
        this.strokes = this.strokes.filter(st => st.id !== action.strokeId);
        changed = this.strokes.length !== count;
      }
    }
    if (changed) {
      if (markDirty) this._markDirty();
      this.render();
    }
  }

  getSnapshot() {
    return this.exportBoardData();
  }

  // ★ 画像としてエクスポート (png/jpeg)
  async exportAsImage(format = "png") {
    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = this.canvas.width;
    tempCanvas.height = this.canvas.height;
    const ctx = tempCanvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);

    ctx.drawImage(this.canvas, 0, 0);

    return tempCanvas.toDataURL(`image/${format}`, IMAGE_EXPORT_QUALITY);
  }

  setPendingObjects(data) {
    if (!data) {
      this.pendingData = null;
    } else {
      this.pendingData = this._hydrateBoardData(data);
    }
    this.render();
  }

  mergePendingObjects() {
    if (!this.pendingData) return;

    const { strokes, objects } = this.pendingData;

    strokes.forEach(st => {
      const newStroke = {
        ...st,
        id: this._newEntityId("stroke"),
        points: st.points.map(p => ({ ...p })),
        isTeacherAnnotation: true
      };
      this.strokes.push(newStroke);
    });

    const idMap = {};
    objects.forEach(o => {
      const newId = this._newEntityId("object");
      idMap[o.id] = newId;

      const newObj = {
        ...o,
        id: newId,
        isTeacherAnnotation: true
      };

      this.objects.push(newObj);
    });

    this.pendingData = null;
    this.render();
  }

  _timerControlLayout(obj) {
    const { x, y, width, height } = this._normalizeRect(obj);
    const pad = Math.max(10, Math.min(width, height) * 0.045);
    const gap = Math.max(8, width * 0.025);
    const columnWidth = (width - pad * 2 - gap) / 2;
    const top = y + Math.max(34, height * 0.14);
    const adjustHeight = Math.max(44, height * 0.16);
    const displayTop = top + adjustHeight + gap;
    const displayHeight = Math.max(48, height * 0.21);
    const downTop = displayTop + displayHeight + gap;
    const actionTop = downTop + adjustHeight + gap;
    const actionHeight = Math.max(44, y + height - pad - actionTop);
    return {
      minuteUp: { x: x + pad, y: top, width: columnWidth, height: adjustHeight },
      secondUp: { x: x + pad + columnWidth + gap, y: top, width: columnWidth, height: adjustHeight },
      display: { x: x + pad, y: displayTop, width: width - pad * 2, height: displayHeight },
      minuteDown: { x: x + pad, y: downTop, width: columnWidth, height: adjustHeight },
      secondDown: { x: x + pad + columnWidth + gap, y: downTop, width: columnWidth, height: adjustHeight },
      startPause: { x: x + pad, y: actionTop, width: columnWidth, height: actionHeight },
      reset: { x: x + pad + columnWidth + gap, y: actionTop, width: columnWidth, height: actionHeight }
    };
  }

  _hitTestTimerControl(obj, wx, wy) {
    if (!obj || obj.kind !== "timer") return null;
    const layout = this._timerControlLayout(obj);
    for (const [name, rect] of Object.entries(layout)) {
      if (name === "display") continue;
      if (
        wx >= rect.x && wx <= rect.x + rect.width &&
        wy >= rect.y && wy <= rect.y + rect.height
      ) return name;
    }
    return null;
  }

  _findTimerControlAt(wx, wy) {
    for (let index = this.objects.length - 1; index >= 0; index -= 1) {
      const obj = this.objects[index];
      const control = this._hitTestTimerControl(obj, wx, wy);
      if (control) return { obj, control };
    }
    return null;
  }

  _primeTimerAudio() {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!this._timerAudioContext) this._timerAudioContext = new AudioContextClass();
      if (this._timerAudioContext.state === "suspended") {
        this._timerAudioContext.resume().catch(() => {});
      }
    } catch (error) {
      console.warn("Timer audio could not be prepared.", error);
    }
  }

  _playTimerAlarm() {
    this._primeTimerAudio();
    const audioContext = this._timerAudioContext;
    if (!audioContext || audioContext.state === "closed") return;
    try {
      const startAt = audioContext.currentTime + 0.02;
      [0, 0.42, 0.84].forEach((delay, index) => {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(index === 2 ? 1046.5 : 880, startAt + delay);
        gain.gain.setValueAtTime(0.0001, startAt + delay);
        gain.gain.exponentialRampToValueAtTime(0.18, startAt + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + delay + 0.28);
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(startAt + delay);
        oscillator.stop(startAt + delay + 0.3);
      });
    } catch (error) {
      console.warn("Timer alarm could not be played.", error);
    }
  }

  _showTimerAlarm(obj, now = Date.now()) {
    if (!obj?.id) return;
    obj.timerAlarmActive = true;
    if (!this._timerAlarmPlayed.has(obj.id)) {
      this._timerAlarmPlayed.add(obj.id);
      this._playTimerAlarm();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    this._timerAlarmNextAt.set(obj.id, now + 1500);
    this._ensureTimerTicker();
  }

  _stopTimerAlarm(obj) {
    if (!obj?.id) return;
    obj.timerAlarmActive = false;
    this._timerAlarmPlayed.delete(obj.id);
    this._timerAlarmNextAt.delete(obj.id);
  }

  _finishTimer(obj, now = Date.now(), { notify = true, alarm = true } = {}) {
    if (!obj || obj.timerState === "finished") return;
    obj.timerState = "finished";
    obj.timerRemainingSeconds = 0;
    obj.timerEndAt = null;
    obj.timerAlarmActive = true;
    this._markDirty();
    if (alarm) this._showTimerAlarm(obj, now);
    if (notify && this.onAction) this.onAction({ type: "modify", object: obj });
  }

  _refreshRunningTimers(now = Date.now()) {
    for (const obj of this.objects) {
      if (obj?.kind !== "timer" || obj.timerState !== "running") continue;
      if (getTimerRemainingSeconds(obj, now) <= 0) this._finishTimer(obj, now);
    }
    const activeAlarmIds = new Set();
    for (const obj of this.objects) {
      if (obj?.kind !== "timer" || !obj.timerAlarmActive || !obj.id) continue;
      activeAlarmIds.add(obj.id);
      const nextAt = this._timerAlarmNextAt.get(obj.id) || 0;
      if (!this._timerAlarmPlayed.has(obj.id) || nextAt <= now) {
        this._timerAlarmPlayed.add(obj.id);
        this._playTimerAlarm();
        this._timerAlarmNextAt.set(obj.id, now + 1500);
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      }
    }
    for (const id of this._timerAlarmPlayed) {
      if (activeAlarmIds.has(id)) continue;
      this._timerAlarmPlayed.delete(id);
      this._timerAlarmNextAt.delete(id);
    }
  }

  _ensureTimerTicker() {
    if (this._destroyed || this._timerTickTimeout != null) return;
    const needsTick = this.objects.some(obj => obj?.kind === "timer" && obj.timerState === "running") ||
      this.objects.some(obj => obj?.kind === "timer" && obj.timerAlarmActive);
    if (!needsTick) return;
    this._timerTickTimeout = setTimeout(() => {
      this._timerTickTimeout = null;
      if (this._destroyed) return;
      this.render();
    }, 100);
  }

  _commitTimerChange(obj) {
    this._markDirty();
    if (this.onAction) this.onAction({ type: "modify", object: obj });
    this.render();
  }

  _handleTimerControl(obj, control) {
    if (!obj || obj.kind !== "timer") return false;
    const now = Date.now();
    const current = getTimerRemainingSeconds(obj, now);

    if (control === "startPause") {
      this._primeTimerAudio();
      this._stopTimerAlarm(obj);
      if (obj.timerState === "running") {
        obj.timerRemainingSeconds = current;
        obj.timerState = current > 0 ? "paused" : "finished";
        obj.timerEndAt = null;
      } else {
        const next = current > 0
          ? current
          : clampTimerSeconds(obj.timerDurationSeconds ?? 300);
        obj.timerRemainingSeconds = next;
        obj.timerState = "running";
        obj.timerEndAt = now + next * 1000;
      }
      this._commitTimerChange(obj);
      this._ensureTimerTicker();
      return true;
    }

    if (control === "reset") {
      this._stopTimerAlarm(obj);
      obj.timerRemainingSeconds = clampTimerSeconds(obj.timerDurationSeconds ?? 300);
      obj.timerState = "idle";
      obj.timerEndAt = null;
      this._commitTimerChange(obj);
      return true;
    }

    const deltas = {
      minuteUp: 60,
      minuteDown: -60,
      secondUp: 1,
      secondDown: -1
    };
    if (!(control in deltas)) return false;
    const next = clampTimerSeconds(current + deltas[control]);
    obj.timerDurationSeconds = next;
    obj.timerRemainingSeconds = next;
    obj.timerState = "idle";
    obj.timerEndAt = null;
    this._commitTimerChange(obj);
    return true;
  }

  _placeTimerAt(wx, wy) {
    const fields = normalizeTimerFields({
      timerDurationSeconds: 300,
      timerRemainingSeconds: 300,
      timerState: "idle",
      timerAlarmActive: false
    });
    const obj = {
      id: this._newEntityId("object"),
      kind: "timer",
      x: wx - 170,
      y: wy - 125,
      width: 340,
      height: 250,
      locked: false,
      ...fields
    };
    this._addObject(obj);
    if (this.onAction) this.onAction({ type: "object", object: obj });
    this.setTool("select");
    this.render();
  }

  setTool(tool) {
    if (this.tool === tool) return;
    this.laserTrail?.end();
    this.textPlacement = null;
    this.tool = tool;
    this.canvas.style.cursor = "";
    if (this.editingObj || this.editingTableCell) {
      this._commitTextEditor();
    }
    if (tool === "highlighter" && !this.highlighterColor) {
      this.setHighlighterColor("#facc15");
    }
    if (this.onToolChange) {
      this.onToolChange(tool);
    }
    this.render();
  }

  setPen(color, width) {
    this.penColor = color;
    this.penWidth = width;
  }

  setHighlighterColor(color) {
    if (color.startsWith("#") && (color.length === 7 || color.length === 4)) {
      const hex =
        color.length === 4
          ? "#" +
          color[1] +
          color[1] +
          color[2] +
          color[2] +
          color[3] +
          color[3]
          : color;
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      this.highlighterColor = `rgba(${r}, ${g}, ${b}, 0.55)`;
    } else {
      this.highlighterColor = color;
    }
  }

  setHighlighterWidth(width) {
    const nextWidth = Number(width);
    if (!Number.isFinite(nextWidth) || nextWidth <= 0) return;
    this.highlighterWidth = nextWidth;
  }

  // ★ board-ui.js から呼ばれる（スタンプ）
  setStampType(stampKey) {
    this.currentStampType = stampKey;
  }

  // ★ 図形ツールから呼ばれる
  setShapeType(shapeType) {
    this.currentShapeType = shapeType || "auto";
  }

  _cloneTableBorder(border = {}) {
    return {
      color: border.color || this.tableDefaults?.border?.color || "#111827",
      width: Math.max(0, Number(border.width ?? this.tableDefaults?.border?.width ?? 2)),
      style: ["solid", "dashed", "dotted", "double", "none"].includes(border.style)
        ? border.style
        : "solid"
    };
  }

  _createDefaultTableCell(source = {}) {
    const defaults = this.tableDefaults || {};
    const defaultBorder = defaults.border || { color: "#111827", width: 2, style: "solid" };
    const sourceBorders = source.borders || {};
    return {
      text: String(source.text || ""),
      fill: source.fill || defaults.fill || "#ffffff",
      fontSize: Math.max(8, Number(source.fontSize || defaults.fontSize || 16)),
      fontFamily: source.fontFamily || defaults.fontFamily || "system-ui",
      bold: source.bold != null ? !!source.bold : !!defaults.bold,
      textColor: source.textColor || defaults.textColor || "#111827",
      textAlign: ["left", "center", "right"].includes(source.textAlign)
        ? source.textAlign
        : (defaults.textAlign || "left"),
      borders: {
        top: this._cloneTableBorder(sourceBorders.top || defaultBorder),
        right: this._cloneTableBorder(sourceBorders.right || defaultBorder),
        bottom: this._cloneTableBorder(sourceBorders.bottom || defaultBorder),
        left: this._cloneTableBorder(sourceBorders.left || defaultBorder)
      }
    };
  }

  _normalizeTableObject(obj) {
    if (!obj || obj.kind !== "table") return obj;
    obj.rows = Math.max(1, Math.min(50, Math.floor(Number(obj.rows) || 2)));
    obj.cols = Math.max(1, Math.min(50, Math.floor(Number(obj.cols) || 2)));
    const totalWidth = Math.max(1, Math.abs(Number(obj.width) || obj.cols * 160));
    const fallbackColWidth = totalWidth / obj.cols;
    const sourceColWidths = Array.isArray(obj.colWidths) ? obj.colWidths : [];
    obj.colWidths = Array.from({ length: obj.cols }, (_, col) => {
      const value = Number(sourceColWidths[col]);
      return Number.isFinite(value) && value > 0 ? value : fallbackColWidth;
    });
    const colWidthTotal = obj.colWidths.reduce((sum, value) => sum + value, 0);
    if (colWidthTotal > 0 && Math.abs(colWidthTotal - totalWidth) > 0.01) {
      const ratio = totalWidth / colWidthTotal;
      obj.colWidths = obj.colWidths.map(value => value * ratio);
    }
    const totalHeight = Math.max(1, Math.abs(Number(obj.height) || obj.rows * 40));
    const fallbackRowHeight = totalHeight / obj.rows;
    const sourceRowHeights = Array.isArray(obj.rowHeights) ? obj.rowHeights : [];
    obj.rowHeights = Array.from({ length: obj.rows }, (_, row) => {
      const value = Number(sourceRowHeights[row]);
      return Number.isFinite(value) && value > 0 ? value : fallbackRowHeight;
    });
    const rowHeightTotal = obj.rowHeights.reduce((sum, value) => sum + value, 0);
    if (rowHeightTotal > 0 && Math.abs(rowHeightTotal - totalHeight) > 0.01) {
      const ratio = totalHeight / rowHeightTotal;
      obj.rowHeights = obj.rowHeights.map(value => value * ratio);
    }
    const sourceCells = Array.isArray(obj.cells) ? obj.cells : [];
    obj.cells = Array.from(
      { length: obj.rows * obj.cols },
      (_, index) => this._createDefaultTableCell(sourceCells[index] || {})
    );
    return obj;
  }

  _getTableCell(obj, row, col) {
    if (!obj || obj.kind !== "table") return null;
    this._normalizeTableObject(obj);
    if (row < 0 || row >= obj.rows || col < 0 || col >= obj.cols) return null;
    return obj.cells[row * obj.cols + col] || null;
  }

  _getTableCellAt(obj, wx, wy) {
    if (!obj || obj.kind !== "table") return null;
    this._normalizeTableObject(obj);
    const { x, y, width, height } = this._normalizeRect(obj);
    if (wx < x || wx > x + width || wy < y || wy > y + height) return null;
    const colMetrics = this._getTableColumnMetrics(obj, width);
    const localX = wx - x;
    const matchedCol = colMetrics.findIndex(metric => localX <= metric.offset + metric.width);
    const col = matchedCol >= 0 ? matchedCol : obj.cols - 1;
    const rowMetrics = this._getTableRowMetrics(obj, height);
    const localY = wy - y;
    const matchedRow = rowMetrics.findIndex(metric => localY <= metric.offset + metric.height);
    const row = matchedRow >= 0 ? matchedRow : obj.rows - 1;
    return { row, col };
  }

  _getTableColumnMetrics(obj, renderedWidth = null) {
    this._normalizeTableObject(obj);
    const targetWidth = Math.max(1, Number(renderedWidth) || Math.abs(obj.width));
    const sourceTotal = obj.colWidths.reduce((sum, value) => sum + value, 0) || targetWidth;
    const scale = targetWidth / sourceTotal;
    let offset = 0;
    return obj.colWidths.map(value => {
      const width = value * scale;
      const metric = { offset, width };
      offset += width;
      return metric;
    });
  }

  _getTableRowMetrics(obj, renderedHeight = null) {
    this._normalizeTableObject(obj);
    const targetHeight = Math.max(1, Number(renderedHeight) || Math.abs(obj.height));
    const sourceTotal = obj.rowHeights.reduce((sum, value) => sum + value, 0) || targetHeight;
    const scale = targetHeight / sourceTotal;
    let offset = 0;
    return obj.rowHeights.map(value => {
      const height = value * scale;
      const metric = { offset, height };
      offset += height;
      return metric;
    });
  }

  _measureTableCellContentHeight(cell, text, cellWidth) {
    const fontSize = cell?.fontSize || 16;
    const fontFamily = cell?.fontFamily || "system-ui";
    const measureCanvas = document.createElement("canvas");
    const measureContext = measureCanvas.getContext("2d");
    measureContext.font = `${cell?.bold ? "bold " : ""}${fontSize}px ${fontFamily}`;
    const maxWidth = Math.max(8, cellWidth - 16);
    let lineCount = 0;
    for (const raw of String(text || "").split("\n")) {
      if (!raw) {
        lineCount += 1;
        continue;
      }
      let current = "";
      for (const ch of raw) {
        const candidate = current + ch;
        if (current && measureContext.measureText(candidate).width > maxWidth) {
          lineCount += 1;
          current = ch;
        } else {
          current = candidate;
        }
      }
      lineCount += 1;
    }
    return Math.max(40, lineCount * fontSize * 1.35 + 16);
  }

  _autoResizeTableRow(obj, row, override = null) {
    if (!obj || obj.kind !== "table" || row < 0 || row >= obj.rows) return false;
    this._normalizeTableObject(obj);
    const colMetrics = this._getTableColumnMetrics(obj, Math.abs(obj.width));
    let requiredHeight = 40;
    for (let col = 0; col < obj.cols; col += 1) {
      const cell = this._getTableCell(obj, row, col);
      const text = override?.col === col ? override.text : cell?.text;
      requiredHeight = Math.max(
        requiredHeight,
        this._measureTableCellContentHeight(cell, text, colMetrics[col]?.width || 1)
      );
    }
    const currentHeight = obj.rowHeights[row] || 40;
    if (requiredHeight <= currentHeight + 0.5) return false;
    obj.rowHeights[row] = requiredHeight;
    const sign = Number(obj.height) < 0 ? -1 : 1;
    obj.height = sign * obj.rowHeights.reduce((sum, value) => sum + value, 0);
    return true;
  }

  _normalizeTableCellPoint(obj, point = {}) {
    this._normalizeTableObject(obj);
    return {
      row: Math.min(obj.rows - 1, Math.max(0, Math.floor(Number(point.row) || 0))),
      col: Math.min(obj.cols - 1, Math.max(0, Math.floor(Number(point.col) || 0)))
    };
  }

  _setTableCellSelection(obj, anchor, focus = anchor, options = {}) {
    if (!obj || obj.kind !== "table") return false;
    const nextAnchor = this._normalizeTableCellPoint(obj, anchor);
    const nextFocus = this._normalizeTableCellPoint(obj, focus);
    this.selectedTableCell = { ...nextFocus };
    this.selectedTableRange = {
      objectId: obj.id,
      anchorRow: nextAnchor.row,
      anchorCol: nextAnchor.col,
      focusRow: nextFocus.row,
      focusCol: nextFocus.col
    };
    this.selectedObj = obj;
    this.multiSelectedObjects = [obj];
    this.multiSelectedStrokes = [];
    this.selectedStroke = null;
    if (options.notify !== false) this._fireSelectionChange();
    return true;
  }

  getSelectedTableCellRange() {
    const obj = this.selectedObj?.kind === "table" ? this.selectedObj : null;
    if (!obj) return null;
    const fallback = this._normalizeTableCellPoint(obj, this.selectedTableCell || { row: 0, col: 0 });
    const source = this.selectedTableRange?.objectId === obj.id
      ? this.selectedTableRange
      : {
          anchorRow: fallback.row,
          anchorCol: fallback.col,
          focusRow: fallback.row,
          focusCol: fallback.col
        };
    const anchor = this._normalizeTableCellPoint(obj, {
      row: source.anchorRow,
      col: source.anchorCol
    });
    const focus = this._normalizeTableCellPoint(obj, {
      row: source.focusRow,
      col: source.focusCol
    });
    return {
      anchorRow: anchor.row,
      anchorCol: anchor.col,
      focusRow: focus.row,
      focusCol: focus.col,
      minRow: Math.min(anchor.row, focus.row),
      maxRow: Math.max(anchor.row, focus.row),
      minCol: Math.min(anchor.col, focus.col),
      maxCol: Math.max(anchor.col, focus.col),
      count: (Math.abs(anchor.row - focus.row) + 1) * (Math.abs(anchor.col - focus.col) + 1)
    };
  }

  extendSelectedTableCellSelection(direction) {
    const obj = this.selectedObj?.kind === "table" ? this.selectedObj : null;
    if (!obj || this.editingTableCell) return false;
    const range = this.getSelectedTableCellRange();
    if (!range) return false;
    const delta = {
      up: [-1, 0],
      down: [1, 0],
      left: [0, -1],
      right: [0, 1]
    }[direction];
    if (!delta) return false;
    const focus = this._normalizeTableCellPoint(obj, {
      row: range.focusRow + delta[0],
      col: range.focusCol + delta[1]
    });
    this._setTableCellSelection(
      obj,
      { row: range.anchorRow, col: range.anchorCol },
      focus
    );
    return true;
  }

  _isNearTableOuterEdge(obj, wx, wy, tolerancePx = 8) {
    if (!obj || obj.kind !== "table") return false;
    const { x, y, width, height } = this._normalizeRect(obj);
    if (wx < x || wx > x + width || wy < y || wy > y + height) return false;
    const tolerance = tolerancePx / Math.max(0.2, this.scale || 1);
    return Math.min(wx - x, x + width - wx, wy - y, y + height - wy) <= tolerance;
  }

  _hitTestTableCellResize(obj, wx, wy, tolerancePx = 7) {
    if (!obj || obj.kind !== "table" || obj.locked) return null;
    this._normalizeTableObject(obj);
    const { x, y, width, height } = this._normalizeRect(obj);
    const tolerance = tolerancePx / Math.max(0.2, this.scale || 1);
    if (
      wx < x - tolerance || wx > x + width + tolerance ||
      wy < y - tolerance || wy > y + height + tolerance
    ) return null;

    const colMetrics = this._getTableColumnMetrics(obj, width);
    const rowMetrics = this._getTableRowMetrics(obj, height);
    const localX = Math.min(width, Math.max(0, wx - x));
    const localY = Math.min(height, Math.max(0, wy - y));
    const matchedCol = colMetrics.findIndex(metric => localX <= metric.offset + metric.width);
    const matchedRow = rowMetrics.findIndex(metric => localY <= metric.offset + metric.height);
    const pointerCol = matchedCol >= 0 ? matchedCol : obj.cols - 1;
    const pointerRow = matchedRow >= 0 ? matchedRow : obj.rows - 1;

    let columnHit = null;
    colMetrics.forEach((metric, index) => {
      const distance = Math.abs(wx - (x + metric.offset + metric.width));
      if (distance <= tolerance && (!columnHit || distance < columnHit.distance)) {
        columnHit = {
          axis: "column",
          index,
          row: Math.min(obj.rows - 1, pointerRow),
          col: index,
          distance
        };
      }
    });

    let rowHit = null;
    rowMetrics.forEach((metric, index) => {
      const distance = Math.abs(wy - (y + metric.offset + metric.height));
      if (distance <= tolerance && (!rowHit || distance < rowHit.distance)) {
        rowHit = {
          axis: "row",
          index,
          row: index,
          col: Math.min(obj.cols - 1, pointerCol),
          distance
        };
      }
    });

    if (columnHit && rowHit) {
      return columnHit.distance <= rowHit.distance ? columnHit : rowHit;
    }
    return columnHit || rowHit;
  }

  _startTableCellResize(obj, hit, wx, wy) {
    if (!obj || obj.kind !== "table" || !hit || obj.locked) return false;
    this._normalizeTableObject(obj);
    const range = this.selectedObj === obj ? this.getSelectedTableCellRange() : null;
    const hitIsSelected = hit.axis === "column"
      ? !!range && hit.index >= range.minCol && hit.index <= range.maxCol
      : !!range && hit.index >= range.minRow && hit.index <= range.maxRow;

    if (!hitIsSelected) {
      this._setTableCellSelection(obj, { row: hit.row, col: hit.col });
    }
    const activeRange = this.getSelectedTableCellRange();
    const indices = hit.axis === "column"
      ? Array.from(
          { length: activeRange.maxCol - activeRange.minCol + 1 },
          (_, offset) => activeRange.minCol + offset
        )
      : Array.from(
          { length: activeRange.maxRow - activeRange.minRow + 1 },
          (_, offset) => activeRange.minRow + offset
        );
    const sourceSizes = hit.axis === "column" ? obj.colWidths : obj.rowHeights;
    this.isResizingTableCells = true;
    this.tableCellResizeStart = {
      obj,
      axis: hit.axis,
      startCoordinate: hit.axis === "column" ? wx : wy,
      indices,
      initialSizes: indices.map(index => sourceSizes[index]),
      beforeSnapshot: this._snapshotTable(obj)
    };
    return true;
  }

  _updateTableCellResize(wx, wy) {
    const start = this.tableCellResizeStart;
    if (!this.isResizingTableCells || !start?.obj) return false;
    const obj = start.obj;
    const sizes = start.axis === "column" ? obj.colWidths : obj.rowHeights;
    const minSize = start.axis === "column" ? 48 : 32;
    const coordinate = start.axis === "column" ? wx : wy;
    const requestedDelta = coordinate - start.startCoordinate;
    const minimumDelta = Math.max(
      ...start.initialSizes.map(size => minSize - size)
    );
    const delta = Math.max(minimumDelta, requestedDelta);
    start.indices.forEach((index, position) => {
      sizes[index] = start.initialSizes[position] + delta;
    });
    if (start.axis === "column") {
      const sign = Number(obj.width) < 0 ? -1 : 1;
      obj.width = sign * obj.colWidths.reduce((sum, value) => sum + value, 0);
    } else {
      const sign = Number(obj.height) < 0 ? -1 : 1;
      obj.height = sign * obj.rowHeights.reduce((sum, value) => sum + value, 0);
    }
    this.render();
    return true;
  }

  _finishTableCellResize() {
    const start = this.tableCellResizeStart;
    this.isResizingTableCells = false;
    this.tableCellResizeStart = null;
    if (!start?.obj) return false;
    const obj = start.obj;
    if (start.axis === "column") {
      for (let row = 0; row < obj.rows; row += 1) {
        this._autoResizeTableRow(obj, row);
      }
    }
    const after = this._snapshotTable(obj);
    if (JSON.stringify(start.beforeSnapshot) === JSON.stringify(after)) {
      this.render();
      return false;
    }
    this.history.push({
      kind: "edit-table",
      object: obj,
      before: start.beforeSnapshot,
      after
    });
    this._markDirty();
    if (this.onAction) this.onAction({ type: "modify", object: obj });
    this.render();
    return true;
  }

  getSelectedTableCellStyle() {
    const obj = this.selectedObj?.kind === "table" ? this.selectedObj : null;
    const selection = this.selectedTableCell || { row: 0, col: 0 };
    const cell = obj ? this._getTableCell(obj, selection.row, selection.col) : null;
    return cell ? JSON.parse(JSON.stringify(cell)) : this._createDefaultTableCell();
  }

  _setTableCellBorder(obj, row, col, side, patch) {
    const opposite = { top: "bottom", right: "left", bottom: "top", left: "right" };
    const neighborOffset = {
      top: [-1, 0], right: [0, 1], bottom: [1, 0], left: [0, -1]
    };
    const cell = this._getTableCell(obj, row, col);
    if (!cell || !opposite[side]) return;
    cell.borders[side] = this._cloneTableBorder({ ...cell.borders[side], ...patch });
    const [dr, dc] = neighborOffset[side];
    const neighbor = this._getTableCell(obj, row + dr, col + dc);
    if (neighbor) {
      neighbor.borders[opposite[side]] = this._cloneTableBorder(cell.borders[side]);
    }
  }

  setSelectedTableCellStyle({
    fill, fontSize, fontFamily, bold, color, align,
    borderSide = "all", borderColor, borderWidth, borderStyle
  } = {}) {
    if (fill) this.tableDefaults.fill = fill;
    if (fontSize != null) this.tableDefaults.fontSize = Math.max(8, Number(fontSize) || 16);
    if (fontFamily) this.tableDefaults.fontFamily = fontFamily;
    if (typeof bold === "boolean") this.tableDefaults.bold = bold;
    if (color) this.tableDefaults.textColor = color;
    if (align) this.tableDefaults.textAlign = align;
    const borderPatch = {};
    if (borderColor) borderPatch.color = borderColor;
    if (borderWidth != null) borderPatch.width = Math.max(0, Number(borderWidth) || 0);
    if (borderStyle) borderPatch.style = borderStyle;
    if (Object.keys(borderPatch).length) {
      this.tableDefaults.border = this._cloneTableBorder({
        ...(this.tableDefaults.border || {}),
        ...borderPatch
      });
    }

    const obj = this.selectedObj?.kind === "table" ? this.selectedObj : null;
    const range = this.getSelectedTableCellRange();
    if (!obj || !range) return;
    const affectedRows = new Set();
    const sides = borderSide === "all"
      ? ["top", "right", "bottom", "left"]
      : [borderSide];
    for (let row = range.minRow; row <= range.maxRow; row += 1) {
      for (let col = range.minCol; col <= range.maxCol; col += 1) {
        const cell = this._getTableCell(obj, row, col);
        if (!cell) continue;
        if (fill) cell.fill = fill;
        if (fontSize != null) cell.fontSize = Math.max(8, Number(fontSize) || 16);
        if (fontFamily) cell.fontFamily = fontFamily;
        if (typeof bold === "boolean") cell.bold = bold;
        if (color) cell.textColor = color;
        if (align) cell.textAlign = align;
        if (Object.keys(borderPatch).length) {
          sides.forEach(side => this._setTableCellBorder(obj, row, col, side, borderPatch));
        }
        affectedRows.add(row);
      }
    }
    if (fontSize != null || fontFamily || typeof bold === "boolean") {
      affectedRows.forEach(row => this._autoResizeTableRow(obj, row));
    }
    this.render();
    this._notifyObjectStyleChanges([obj]);
    this._fireSelectionChange();
  }

  _notifyObjectStyleChanges(targets) {
    const changedTargets = (targets || []).filter(Boolean);
    if (!changedTargets.length) return;
    this._markDirty();
    if (this.onAction) {
      changedTargets.forEach(object => {
        this.onAction({ type: "modify", object });
      });
    }
  }

  // ★ 選択中図形の線色変更
  setSelectedStrokeColor(color) {
    if (!color) return;
    this.shapeDefaults.stroke = color;
    const targets = this.multiSelectedObjects && this.multiSelectedObjects.length
      ? this.multiSelectedObjects
      : (this.selectedObj ? [this.selectedObj] : []);

    targets.forEach(o => {
      if (!o) return;
      if (SHAPE_KINDS.has(o.kind)) {
        o.stroke = color;
      }
    });
    this.render();
    this._notifyObjectStyleChanges(targets.filter(o => o && SHAPE_KINDS.has(o.kind)));
  }

  // ★ 選択中図形の線の太さ変更
  setSelectedStrokeWidth(width) {
    if (!width || width <= 0) return;
    this.shapeDefaults.strokeWidth = width;
    const targets = this.multiSelectedObjects && this.multiSelectedObjects.length
      ? this.multiSelectedObjects
      : (this.selectedObj ? [this.selectedObj] : []);

    targets.forEach(o => {
      if (!o) return;
      if (SHAPE_KINDS.has(o.kind)) {
        o.strokeWidth = width;
      }
    });
    this.render();
    this._notifyObjectStyleChanges(targets.filter(o => o && SHAPE_KINDS.has(o.kind)));
  }

  setSelectedShapeFill(color) {
    if (!color) return;
    this.shapeDefaults.fill = color;
    const targets = this.multiSelectedObjects && this.multiSelectedObjects.length
      ? this.multiSelectedObjects
      : (this.selectedObj ? [this.selectedObj] : []);

    targets.forEach(o => {
      if (o && FILLABLE_SHAPE_KINDS.has(o.kind)) o.fill = color;
    });
    this.render();
    this._notifyObjectStyleChanges(targets.filter(o => o && SHAPE_KINDS.has(o.kind)));
  }

  setSelectedShapeDepth(depthRatio) {
    const ratio = Math.max(0.12, Math.min(0.48, Number(depthRatio) || 0.24));
    this.shapeDefaults.depthRatio = ratio;
    const targets = this.multiSelectedObjects && this.multiSelectedObjects.length
      ? this.multiSelectedObjects
      : (this.selectedObj ? [this.selectedObj] : []);

    targets.forEach(o => {
      if (!o || !["tri-prism", "rect-prism", "cylinder"].includes(o.kind)) return;
      if (o.kind === "cylinder") {
        o.depth = ratio;
      } else {
        o.depth = Math.max(12, Math.min(80, Math.min(Math.abs(o.width), Math.abs(o.height)) * ratio));
      }
    });
    this.render();
    this._notifyObjectStyleChanges(targets.filter(o => o && FILLABLE_SHAPE_KINDS.has(o.kind)));
  }

  // ★ 選択状態を設定（内部用）
  _setSelected(obj) {
    this.selectedObj = obj;
    if (obj?.kind === "table") {
      this._normalizeTableObject(obj);
      const row = Math.min(obj.rows - 1, Math.max(0, this.selectedTableCell?.row || 0));
      const col = Math.min(obj.cols - 1, Math.max(0, this.selectedTableCell?.col || 0));
      this.selectedTableCell = { row, col };
      if (this.selectedTableRange?.objectId === obj.id) {
        const range = this.getSelectedTableCellRange();
        this.selectedTableRange = {
          objectId: obj.id,
          anchorRow: range.anchorRow,
          anchorCol: range.anchorCol,
          focusRow: range.focusRow,
          focusCol: range.focusCol
        };
      } else {
        this.selectedTableRange = {
          objectId: obj.id,
          anchorRow: row,
          anchorCol: col,
          focusRow: row,
          focusCol: col
        };
      }
    } else {
      this.selectedTableCell = null;
      this.selectedTableRange = null;
    }
    this.multiSelectedObjects = obj ? [obj] : [];
    this.multiSelectedStrokes = [];
    this.selectedStroke = null;
    this._fireSelectionChange();
  }

  // ★ ストロークの選択状態を設定（内部用）
  _setSelectedStroke(stroke, additive = false) {
    if (!stroke) {
      this.selectedStroke = null;
      this.multiSelectedStrokes = [];
      // 単体選択リセットの場合はオブジェクト選択もクリア
      if (!additive) {
        this.selectedObj = null;
        this.multiSelectedObjects = [];
        this.selectedTableCell = null;
        this.selectedTableRange = null;
      }
      this._fireSelectionChange();
      return;
    }

    if (additive) {
      // 追加選択（Shift+クリック）の場合
      if (!this.multiSelectedStrokes.includes(stroke)) {
        this.multiSelectedStrokes.push(stroke);
      }
      this.selectedStroke = stroke;
    } else {
      // 単体選択の場合
      this.multiSelectedStrokes = [stroke];
      this.selectedStroke = stroke;

      // ストロークだけ選択するので、オブジェクト選択はクリア
      this.selectedObj = null;
      this.multiSelectedObjects = [];
      this.selectedTableCell = null;
      this.selectedTableRange = null;
    }

    this._fireSelectionChange();
  }


  // ★ 選択変更イベントを発火
  _fireSelectionChange() {
    if (this.onSelectionChange && typeof this.onSelectionChange === "function") {
      this.onSelectionChange(this.selectedObj || null);
    }
    this.render();
  }

  // ★ 選択中オブジェクトを最前面へ
  bringSelectionToFront() {
    const objs = this.multiSelectedObjects || [];
    const strokes = this.multiSelectedStrokes || [];
    if (!objs.length && !strokes.length) return;

    objs.forEach(o => {
      const idx = this.objects.indexOf(o);
      if (idx >= 0) {
        this.objects.splice(idx, 1);
        this.objects.push(o);
      }
    });

    strokes.forEach(s => {
      const idx = this.strokes.indexOf(s);
      if (idx >= 0) {
        this.strokes.splice(idx, 1);
        this.strokes.push(s);
      }
    });

    this.render();
  }

  // ★ 選択中オブジェクトを最背面へ
  sendSelectionToBack() {
    const objs = this.multiSelectedObjects || [];
    const strokes = this.multiSelectedStrokes || [];
    if (!objs.length && !strokes.length) return;

    objs.forEach(o => {
      const idx = this.objects.indexOf(o);
      if (idx >= 0) {
        this.objects.splice(idx, 1);
        this.objects.unshift(o);
      }
    });

    strokes.forEach(s => {
      const idx = this.strokes.indexOf(s);
      if (idx >= 0) {
        this.strokes.splice(idx, 1);
        this.strokes.unshift(s);
      }
    });

    this.render();
  }

  async loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        this.bgCanvas.width = img.width;
        this.bgCanvas.height = img.height;
        this.bgCtx.clearRect(0, 0, img.width, img.height);
        this.bgCtx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);

        this.scale = 1;
        this.offsetX = (this.canvas.width - img.width) / 2;
        this.offsetY = (this.canvas.height - img.height) / 2;
        this.backgroundAsset = {
          assetKey: this._newAssetKey(),
          assetPath: null,
          assetMimeType: file.type || "image/jpeg",
        };
        this.render();
        if (this.onAction) this.onAction({ type: "refresh" });
        resolve();
      };
      img.onerror = err => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }

  // ★ 背景画像を更新（パン・ズーム状態を維持するか選択可）
  async setBackgroundImage(dataUrl, maintainTransform = true) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        this.bgCanvas.width = img.width;
        this.bgCanvas.height = img.height;
        this.bgCtx.clearRect(0, 0, img.width, img.height);
        this.bgCtx.drawImage(img, 0, 0);

        if (!maintainTransform) {
          this.scale = 1;
          this.offsetX = (this.canvas.width - img.width) / 2;
          this.offsetY = (this.canvas.height - img.height) / 2;
        }
        this.backgroundAsset = {
          assetKey: this._newAssetKey(),
          assetPath: null,
          assetMimeType: "",
        };
        this.render();
        if (this.onAction) this.onAction({ type: "refresh" });
        resolve();
      };
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  async loadPdfFile(file, { layout = "stack", onMultiplePages = null } = {}) {
    const pdfData = new Uint8Array(await file.arrayBuffer());
    const loadingTask = pdfjsLib.getDocument({ data: pdfData, isEvalSupported: false });

    try {
      const pdf = await loadingTask.promise;
      if (pdf.numPages > 1 && typeof onMultiplePages === "function") {
        layout = await onMultiplePages(pdf.numPages);
        if (!layout) return { cancelled: true };
      }
      layout = layout === "separate" ? "separate" : "stack";

      this.bgCanvas.width = 0;
      this.bgCanvas.height = 0;
      this.backgroundAsset = null;

      const pageMargin = 40;
      let currentY = 0;
      const initialPageId = this.activePageId;

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        if (layout === "separate" && pageNum > 1) {
          this.addPage(`PDF ${pageNum}`);
        }
        const page = await pdf.getPage(pageNum);
        const displayViewport = page.getViewport({ scale: PDF_DISPLAY_SCALE });
        const requestedRenderViewport = page.getViewport({ scale: PDF_RENDER_SCALE });
        const requestedLongestEdge = Math.max(
          requestedRenderViewport.width,
          requestedRenderViewport.height
        );
        const renderScale = requestedLongestEdge > PDF_EXPORT_MAX_SIZE
          ? PDF_RENDER_SCALE * (PDF_EXPORT_MAX_SIZE / requestedLongestEdge)
          : PDF_RENDER_SCALE;
        const renderViewport = page.getViewport({ scale: renderScale });

        const pageCanvas = document.createElement("canvas");
        pageCanvas.width = Math.max(1, Math.round(renderViewport.width));
        pageCanvas.height = Math.max(1, Math.round(renderViewport.height));
        const pageCtx = pageCanvas.getContext("2d");
        pageCtx.imageSmoothingEnabled = true;
        pageCtx.imageSmoothingQuality = "high";

        await page.render({
          canvasContext: pageCtx,
          viewport: renderViewport
        }).promise;

        const id = this._newEntityId("object");
        const obj = {
          id,
          kind: "image",
          assetKey: this._newAssetKey(),
          x: 0,
          y: layout === "stack" ? currentY : 0,
          width: displayViewport.width,
          height: displayViewport.height,
          image: pageCanvas,
          sourceType: "pdf-page",
          cachedImageDataUrl: null,
          cachedImageWidth: 0,
          cachedImageHeight: 0
        };
        this._addObject(obj);

        if (layout === "stack") currentY += displayViewport.height + pageMargin;

        this.scale = 1;
        this.offsetX = 40;
        this.offsetY = 40;
      }

      if (layout === "separate" && this.activePageId !== initialPageId) {
        this.selectPage(initialPageId);
      }

      this.render();
      if (this.onAction) this.onAction({ type: "refresh" });
      return { layout, pageCount: pdf.numPages };
    } finally {
      loadingTask.destroy?.();
    }
  }

  hasSelection() {
    return (
      (this.multiSelectedObjects && this.multiSelectedObjects.length > 0) ||
      (this.multiSelectedStrokes && this.multiSelectedStrokes.length > 0)
    );
  }

  clearAll() {
    this.laserTrail?.clear();
    this.strokes = [];
    this.objects = [];
    this.history = [];
    this.redoHistory = [];
    this._notifyHistoryChange();
    this._setSelected(null);

    this.bgCanvas.width = 0;
    this.bgCanvas.height = 0;
    this.backgroundAsset = null;
    this._backgroundLoadPromise = Promise.resolve();

    // ★ 追加：変更フラグを立てる
    this._markDirty();

    this.render();
    if (this.onAction) this.onAction({ type: "refresh" });
  }

  // Store inverse operations, retaining media objects and references used by
  // older history entries. Replacing the whole board would break those references.
  _inverseHistoryEntry(entry) {
    if (entry.kind === "stroke") {
      const index = this.strokes.indexOf(entry.stroke);
      return index < 0 ? null : { kind: "delete-stroke", stroke: entry.stroke, index };
    }
    if (entry.kind === "object") {
      const index = this.objects.findIndex(object => object.id === entry.id);
      return index < 0 ? null : { kind: "delete-object", object: this.objects[index], index };
    }
    if (entry.kind === "delete-stroke") return { kind: "stroke", stroke: entry.stroke };
    if (entry.kind === "delete-object") return { kind: "object", id: entry.object.id };
    if (entry.kind === "delete-multi" || entry.kind === "remove-multi") {
      return { ...entry, kind: entry.kind === "delete-multi" ? "remove-multi" : "delete-multi" };
    }
    if (entry.kind === "transform") {
      const capture = (target, before) => Object.fromEntries(Object.keys(before).map(key =>
        [key, key === "points" ? target.points?.map(point => ({ ...point })) : target[key]]));
      return { ...entry,
        objects: (entry.objects || []).map(item => ({ ...item, before: capture(item.obj, item.before) })),
        strokes: (entry.strokes || []).map(item => ({ ...item, before: capture(item.stroke, item.before) }))
      };
    }
    if (entry.kind === "edit-table") return { ...entry, before: this._snapshotTable(entry.object) };
    if (entry.kind === "edit-table-cell") {
      return { ...entry, before: this._getTableCell(entry.object, entry.row, entry.col)?.text || "" };
    }
    if (entry.kind === "edit-text" || entry.kind === "text-appearance") {
      return { ...entry, before: Object.fromEntries(Object.keys(entry.before).map(key => [key, entry.object[key]])) };
    }
    return null;
  }

  undoLast() {
    this._replayHistory(this.history, this.redoHistory ||= []);
  }

  redoLast() {
    this._replayHistory(this.redoHistory ||= [], this.history);
  }

  _replayHistory(source, destination) {
    const last = source.pop();
    if (!last) return;
    const inverse = this._inverseHistoryEntry(last);
    if (!inverse) {
      this._notifyHistoryChange();
      return;
    }
    this._applyHistoryEntry(last);
    destination.push(inverse);
    this._notifyHistoryChange();
  }

  _applyHistoryEntry(last) {

    // ストロークの追加を取り消し
    if (last.kind === "stroke") {
      const idx = this.strokes.indexOf(last.stroke);
      if (idx >= 0) {
        this.strokes.splice(idx, 1);
        this.onAction?.({ type: "delete-stroke", strokeId: last.stroke.id });
        this._setSelected(null);
      }
    }

    // オブジェクトの追加を取り消し（_addObject で push されるもの）
    else if (last.kind === "object") {
      const idx = this.objects.findIndex(o => o.id === last.id);
      if (idx >= 0) {
        this.objects.splice(idx, 1);
        this.onAction?.({ type: "delete", objectId: last.id });
      }
      this._setSelected(null);
    }

    // 単一オブジェクト削除の UNDO（_deleteObject 用）
    else if (last.kind === "delete-object") {
      const index =
        typeof last.index === "number" ? last.index : this.objects.length;
      this.objects.splice(index, 0, last.object);
      this._setSelected(last.object);
      this.onAction?.({ type: "refresh" });
    }

    // 複数オブジェクト／ストローク削除の UNDO（deleteSelection 用）
    else if (last.kind === "delete-multi") {
      if (last.objects) {
        // Indices were captured as items were removed; reverse that removal order.
        [...last.objects].reverse().forEach(entry => {
          const idx =
            typeof entry.index === "number" ? entry.index : this.objects.length;
          this.objects.splice(idx, 0, entry.object);
        });
      }
      if (last.strokes) {
        [...last.strokes].reverse().forEach(entry => {
          const idx =
            typeof entry.index === "number" ? entry.index : this.strokes.length;
          this.strokes.splice(idx, 0, entry.stroke);
        });
      }

      this.multiSelectedObjects = last.objects
        ? last.objects.map(e => e.object)
        : [];
      this.multiSelectedStrokes = last.strokes
        ? last.strokes.map(e => e.stroke)
        : [];
      this.selectedObj =
        this.multiSelectedObjects.find(
          o => o.kind === "text" || o.kind === "link"
        ) || this.multiSelectedObjects[0] || null;
      this.selectedStroke = this.multiSelectedStrokes[0] || null;
      this._fireSelectionChange();
      // Restore media assets and stacking order through the existing snapshot path.
      this.onAction?.({ type: "refresh" });
    }

    else if (last.kind === "remove-multi") {
      for (const { object } of last.objects || []) {
        const index = this.objects.indexOf(object);
        if (index >= 0) {
          this.objects.splice(index, 1);
          this.onAction?.({ type: "delete", objectId: object.id });
        }
      }
      for (const { stroke } of last.strokes || []) {
        const index = this.strokes.indexOf(stroke);
        if (index >= 0) {
          this.strokes.splice(index, 1);
          this.onAction?.({ type: "delete-stroke", strokeId: stroke.id });
        }
      }
      this._setSelected(null);
    }

    // ★ 教員モードの消しゴムによるストローク削除の UNDO
    else if (last.kind === "delete-stroke") {
      const index =
        typeof last.index === "number" ? last.index : this.strokes.length;
      this.strokes.splice(index, 0, last.stroke);
      this.onAction?.({ type: "refresh" });
    }

    // ★ 移動／リサイズ（オブジェクト＋ストローク）の UNDO
    else if (last.kind === "transform") {
      if (last.objects) {
        last.objects.forEach(entry => {
          const obj = entry.obj;
          const before = entry.before;
          if (!obj || !before) return;
          obj.x = before.x;
          obj.y = before.y;
          if (before.width != null) obj.width = before.width;
          if (before.height != null) obj.height = before.height;
          for (const key of ["curve", "curveAxis", "arcStart", "arcSweep", "shapeVertices"]) {
            if (Object.prototype.hasOwnProperty.call(before, key)) obj[key] = before[key] == null ? null : JSON.parse(JSON.stringify(before[key]));
          }
          if (before.points && obj.points) {
            obj.points = before.points.map(p => ({ x: p.x, y: p.y }));
          }
        });
      }
      if (last.strokes) {
        last.strokes.forEach(entry => {
          const stroke = entry.stroke;
          const before = entry.before;
          if (!stroke || !before || !before.points) return;
          stroke.points = before.points.map(p => ({ x: p.x, y: p.y }));
          if (before.width != null) stroke.width = before.width;
        });
      }
    }

    else if (last.kind === "text-appearance") {
      Object.assign(last.object, last.before);
      this.onAction?.({ type: "modify", object: { ...last.object } });
      this._fireSelectionChange();
    }

    // ★ テキスト編集の UNDO
    else if (last.kind === "edit-text") {
      const obj = last.object;
      const before = last.before;
      if (obj && before) {
        obj.text = before.text;
        if (before.width != null) obj.width = before.width;
        if (before.height != null) obj.height = before.height;
        this.onAction?.({ type: "modify", object: { ...obj } });
      }
    }

    else if (last.kind === "edit-table-cell") {
      const cell = this._getTableCell(last.object, last.row, last.col);
      if (cell) cell.text = last.before || "";
    }

    else if (last.kind === "edit-table") {
      this._restoreTableSnapshot(last.object, last.before);
      this._setSelected(last.object);
    }

    // ★ 追加：UNDO も状態変化なので未保存フラグを立てる
    this._markDirty({ preserveRedo: true });

    // Geometry/table changes need the same refresh path as restored media.
    if (["transform", "edit-table", "edit-table-cell"].includes(last.kind)) {
      this.onAction?.({ type: "refresh" });
    }
    this._fireSelectionChange();
    this.render();
  }


  copySelection() {
    const selectedObjects = new Set(this.multiSelectedObjects?.length
      ? this.multiSelectedObjects : this.selectedObj ? [this.selectedObj] : []);
    const selectedStrokes = new Set(this.multiSelectedStrokes?.length
      ? this.multiSelectedStrokes : this.selectedStroke ? [this.selectedStroke] : []);
    // Keep board stacking order, regardless of the order of Shift-clicks.
    const objects = this.objects.filter(obj => selectedObjects.has(obj));
    const strokes = this.strokes.filter(stroke => selectedStrokes.has(stroke));
    if (!objects.length && !strokes.length) return;
    this.clipboard = {
      objects: objects.map(obj => this._cloneClipboardItem(obj)),
      strokes: strokes.map(stroke => this._cloneClipboardItem(stroke))
    };
  }

  _cloneClipboardItem(item) {
    // Image pixels can be shared; editable data must be independent copies.
    const { image, ...data } = item;
    const clone = JSON.parse(JSON.stringify(data));
    if (image !== undefined) clone.image = image;
    return clone;
  }

  pasteSelection() {
    if (!this.clipboard) return;
    const groups = new Map();
    const cloneItem = (base, type) => {
      const item = this._cloneClipboardItem(base);
      item.id = this._newEntityId(type);
      if (type === "object") {
        item.x += 40;
        item.y += 40;
      }
      if (item.points) {
        item.points = item.points.map(point => ({ ...point, x: point.x + 40, y: point.y + 40 }));
      }
      if (item.groupId) {
        if (!groups.has(item.groupId)) groups.set(item.groupId, this._newEntityId("group"));
        item.groupId = groups.get(item.groupId);
      }
      if (this.isTeacherMode) item.isTeacherAnnotation = true;
      return item;
    };
    const objects = this.clipboard.objects.map(obj => cloneItem(obj, "object"));
    const strokes = this.clipboard.strokes.map(stroke => cloneItem(stroke, "stroke"));
    if (!objects.length && !strokes.length) return;
    // Undo removes in order; each removal exposes the next item at this index.
    this.history.push({
      kind: "remove-multi",
      objects: objects.map(object => ({ object, index: this.objects.length })),
      strokes: strokes.map(stroke => ({ stroke, index: this.strokes.length }))
    });
    this.objects.push(...objects);
    this.strokes.push(...strokes);
    this._setSelected(null);
    this.multiSelectedObjects = objects;
    this.multiSelectedStrokes = strokes;
    this.selectedObj = objects.find(obj => obj.kind === "text" || obj.kind === "link") || objects[0] || null;
    this.selectedStroke = strokes[0] || null;
    this._fireSelectionChange();
    this._markDirty();
    this.render();
    this.onAction?.({ type: "refresh" });
  }

  deleteSelection() {
    const objs = (this.multiSelectedObjects || []).filter(o => !o.locked);
    const strokes = (this.multiSelectedStrokes || []).filter(s => !s.locked);

    if (!objs.length && !strokes.length) return;

    const deletedObjects = [];
    const deletedStrokes = [];

    objs.forEach(o => {
      const idx = this.objects.indexOf(o);
      if (idx !== -1) {
        this.objects.splice(idx, 1);
        deletedObjects.push({ object: o, index: idx });
      }
    });

    strokes.forEach(s => {
      const idx = this.strokes.indexOf(s);
      if (idx !== -1) {
        this.strokes.splice(idx, 1);
        deletedStrokes.push({ stroke: s, index: idx });
      }
    });

    this.history.push({
      kind: "delete-multi",
      objects: deletedObjects,
      strokes: deletedStrokes
    });

    this.selectedObj = null;
    this.selectedStroke = null;
    this.selectedTableCell = null;
    this.selectedTableRange = null;
    this.multiSelectedObjects = [];
    this.multiSelectedStrokes = [];
    this._fireSelectionChange();

    // ★ 追加：変更フラグを立てる
    this._markDirty();

    this.render();
    if (this.onAction) {
      deletedObjects.forEach(entry => {
        if (entry.object.id != null) {
          this.onAction({ type: "delete", objectId: entry.object.id });
        }
      });
      deletedStrokes.forEach(entry => {
        if (entry.stroke.id != null) {
          this.onAction({ type: "delete-stroke", strokeId: entry.stroke.id });
        }
      });
    }
  }

  canUngroupSelection() {
    const objs = this.multiSelectedObjects || [];
    const strokes = this.multiSelectedStrokes || [];
    const all = [...objs, ...strokes];

    if (all.length === 0) return false;

    const firstGroupId = all[0].groupId;
    if (!firstGroupId) return false;

    return all.every(item => item.groupId === firstGroupId);
  }

  groupSelection() {
    const objs = this.multiSelectedObjects || [];
    const strokes = this.multiSelectedStrokes || [];
    const all = [...objs, ...strokes];

    if (all.length <= 1) return;

    const groupId = this.canUngroupSelection()
      ? null
      : Date.now().toString(36) + Math.random().toString(36).slice(2);
    all.forEach(item => { item.groupId = groupId; });
    this._markDirty();
    this.onAction?.({ type: "refresh" });

    this.selectedObj =
      objs.find(o => o.kind === "text" || o.kind === "link") ||
      objs[0] ||
      null;
    this.selectedStroke = strokes[0] || null;

    this._fireSelectionChange();
    this.render();
  }

  toggleLockSelection() {
    const objs = this.multiSelectedObjects || [];
    const strokes = this.multiSelectedStrokes || [];
    const selectedItems = [...objs, ...strokes];
    if (!selectedItems.length) return;

    // Locked items remain selectable.  When a selection contains a locked item,
    // the lock button is an explicit unlock action for that selection; otherwise
    // it locks the selected items.
    const shouldUnlock = selectedItems.some(item => item.locked);
    selectedItems.forEach(item => {
      item.locked = !shouldUnlock;
    });

    this._markDirty();
    this.render();
    if (this.onAction) this.onAction({ type: "refresh" });
  }

  _createYouTubePlayerLayer() {
    const container = this.canvas.parentElement;
    if (!container) return null;
    if (window.getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }
    const layer = document.createElement("div");
    layer.className = "youtube-player-layer";
    layer.setAttribute("aria-live", "polite");
    container.appendChild(layer);
    return layer;
  }

  _normalizeYouTubeObject(obj) {
    if (!obj || obj.kind !== "youtube") return obj;
    const parsed = parseYouTubeUrl(obj.url || "");
    if (!buildYouTubeEmbedUrl(obj.videoId, obj.startSeconds) && parsed) {
      obj.videoId = parsed.videoId;
    }
    obj.startSeconds = Math.max(
      0,
      Math.floor(Number(obj.startSeconds ?? parsed?.startSeconds) || 0)
    );
    if (buildYouTubeEmbedUrl(obj.videoId, obj.startSeconds)) {
      const timeSuffix = obj.startSeconds ? `&t=${obj.startSeconds}s` : "";
      obj.url = `https://www.youtube.com/watch?v=${obj.videoId}${timeSuffix}`;
    } else {
      obj.url = "";
    }
    const rect = this._normalizeRect(obj);
    obj.x = rect.x;
    obj.y = rect.y;
    obj.width = Math.max(200, rect.width || 480);
    obj.height = Math.max(200, rect.height || 270);
    obj.rotation = 0;
    return obj;
  }

  _isYouTubePlayButtonHit(obj, wx, wy) {
    if (!this.allowYouTubePlayback || obj?.kind !== "youtube") return false;
    const { x, y, width, height } = this._normalizeRect(obj);
    const radius = Math.max(28, Math.min(width, height) * 0.16);
    const dx = wx - (x + width / 2);
    const dy = wy - (y + height / 2);
    return dx * dx + dy * dy <= radius * radius;
  }

  activateYouTubePlayer(obj) {
    if (!this.allowYouTubePlayback || obj?.kind !== "youtube") return false;
    if (!this.objects.some(candidate => candidate.id === obj.id)) return false;
    this._normalizeYouTubeObject(obj);
    const embedUrl = buildYouTubeEmbedUrl(obj.videoId, obj.startSeconds);
    if (!embedUrl || !this.youtubePlayerLayer) return false;

    const { width, height } = this._normalizeRect(obj);
    if (width * this.scale < 200 || height * this.scale < 200) {
      window.alert?.("YouTube動画を再生するには、200×200px以上に表示されるまで拡大してください。");
      return false;
    }

    this.closeVideoPlayer();
    this.closeYouTubePlayer();

    const shell = document.createElement("div");
    shell.className = "youtube-player-shell";
    shell.dataset.youtubeObjectId = String(obj.id);

    const iframe = document.createElement("iframe");
    iframe.className = "youtube-player-frame";
    iframe.src = embedUrl;
    iframe.title = "YouTube動画プレーヤー";
    iframe.loading = "eager";
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.allow = "encrypted-media; picture-in-picture; web-share";
    iframe.setAttribute("allowfullscreen", "");

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "youtube-player-close";
    closeButton.textContent = "編集に戻る";
    closeButton.title = "動画プレーヤーを閉じて、移動・サイズ変更に戻る";
    closeButton.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      this.closeYouTubePlayer();
      this.render();
    });

    shell.append(iframe, closeButton);
    this.youtubePlayerLayer.appendChild(shell);
    this.activeYouTubePlayer = { objectId: obj.id, shell, iframe };
    this._syncYouTubePlayerOverlay();
    return true;
  }

  closeYouTubePlayer() {
    if (!this.activeYouTubePlayer) return;
    this.activeYouTubePlayer.shell?.remove();
    this.activeYouTubePlayer = null;
  }

  _syncYouTubePlayerOverlay() {
    const active = this.activeYouTubePlayer;
    if (!active) return;
    const obj = this.objects.find(candidate => candidate.id === active.objectId);
    if (!obj || obj.kind !== "youtube" || !this.allowYouTubePlayback) {
      this.closeYouTubePlayer();
      return;
    }

    const { x, y, width, height } = this._normalizeRect(obj);
    const screen = this._worldToScreen(x, y);
    const widthPx = width * this.scale;
    const heightPx = height * this.scale;
    if (widthPx < 200 || heightPx < 200) {
      this.closeYouTubePlayer();
      return;
    }

    active.shell.style.left = `${screen.x}px`;
    active.shell.style.top = `${screen.y}px`;
    active.shell.style.width = `${widthPx}px`;
    active.shell.style.height = `${heightPx}px`;
    active.shell.classList.toggle("youtube-player-shell--controls-below", screen.y < 54);
  }

  _createVideoPlayerLayer() {
    const container = this.canvas.parentElement;
    if (!container) return null;
    if (window.getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }
    const layer = document.createElement("div");
    layer.className = "video-player-layer";
    layer.setAttribute("aria-live", "polite");
    container.appendChild(layer);
    return layer;
  }

  _normalizeVideoObject(obj) {
    // Video and audio share the existing serialized media asset fields and
    // editing lifecycle; kind determines the native playback element.
    if (!obj || (obj.kind !== "video" && obj.kind !== "audio")) return obj;
    const rect = this._normalizeRect(obj);
    const aspect = Number(obj.videoWidth) > 0 && Number(obj.videoHeight) > 0
      ? Number(obj.videoWidth) / Number(obj.videoHeight)
      : 16 / 9;
    obj.x = rect.x;
    obj.y = rect.y;
    obj.width = Math.max(240, rect.width || 560);
    obj.height = Math.max(135, rect.height || obj.width / aspect);
    obj.rotation = 0;
    obj.fileName = String(obj.fileName || (obj.kind === "audio" ? "音声" : "動画")).slice(0, 160);
    obj.assetKey = obj.assetKey || this._newAssetKey();
    obj.assetPath = obj.assetPath || null;
    obj.assetMimeType = String(obj.assetMimeType || (obj.kind === "audio" ? "audio/mpeg" : "video/mp4"));
    obj.assetSizeBytes = Math.max(0, Number(obj.assetSizeBytes) || 0);
    obj.videoWidth = Math.max(0, Number(obj.videoWidth) || 0);
    obj.videoHeight = Math.max(0, Number(obj.videoHeight) || 0);
    obj.videoObjectUrl = String(obj.videoObjectUrl || obj.videoDataUrl || "");
    return obj;
  }

  _isVideoPlayButtonHit(obj, wx, wy) {
    if (!this.allowVideoPlayback || (obj?.kind !== "video" && obj?.kind !== "audio")) return false;
    const { x, y, width, height } = this._normalizeRect(obj);
    const radius = Math.max(28, Math.min(width, height) * 0.16);
    const dx = wx - (x + width / 2);
    const dy = wy - (y + height / 2);
    return dx * dx + dy * dy <= radius * radius;
  }

  activateVideoPlayer(obj) {
    if (!this.allowVideoPlayback || (obj?.kind !== "video" && obj?.kind !== "audio")) return false;
    if (!this.objects.some(candidate => candidate.id === obj.id)) return false;
    this._normalizeVideoObject(obj);
    if (!obj.videoObjectUrl || !this.videoPlayerLayer) {
      window.alert?.("メディアデータを読み込めませんでした。保存後にもう一度開いてください。");
      return false;
    }

    const { width, height } = this._normalizeRect(obj);
    if (width * this.scale < 240 || height * this.scale < 135) {
      window.alert?.("動画を再生するには、240×135px以上に表示されるまで拡大してください。");
      return false;
    }

    this.closeYouTubePlayer();
    this.closeVideoPlayer();

    const shell = document.createElement("div");
    shell.className = "video-player-shell";
    shell.classList.toggle("audio-player-shell", obj.kind === "audio");
    shell.dataset.videoObjectId = String(obj.id);

    const video = document.createElement(obj.kind === "audio" ? "audio" : "video");
    video.className = "video-player-media";
    video.src = obj.videoObjectUrl;
    video.controls = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.setAttribute("controlslist", "nodownload");
    video.setAttribute("aria-label", `${obj.fileName || "メディア"}の再生プレーヤー`);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "video-player-close";
    closeButton.textContent = "編集に戻る";
    closeButton.title = "動画を閉じて、移動・サイズ変更に戻る";
    closeButton.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      this.closeVideoPlayer();
      this.render();
    });

    const handleVideoError = () => {
      this.closeVideoPlayer();
      this.render();
      window.alert?.("このファイルをブラウザで再生できませんでした。音声はMP3・WAV、動画はMP4・WebM形式をお試しください。");
    };
    video.addEventListener("error", handleVideoError, { once: true });

    shell.append(video, closeButton);
    this.videoPlayerLayer.appendChild(shell);
    this.activeVideoPlayer = { objectId: obj.id, shell, video, handleVideoError };
    this._syncVideoPlayerOverlay();
    return true;
  }

  closeVideoPlayer() {
    if (!this.activeVideoPlayer) return;
    this.activeVideoPlayer.video?.removeEventListener?.("error", this.activeVideoPlayer.handleVideoError);
    this.activeVideoPlayer.video?.pause?.();
    this.activeVideoPlayer.video?.removeAttribute("src");
    this.activeVideoPlayer.video?.load?.();
    this.activeVideoPlayer.shell?.remove();
    this.activeVideoPlayer = null;
  }

  _syncVideoPlayerOverlay() {
    const active = this.activeVideoPlayer;
    if (!active) return;
    const obj = this.objects.find(candidate => candidate.id === active.objectId);
    if (!obj || (obj.kind !== "video" && obj.kind !== "audio") || !this.allowVideoPlayback) {
      this.closeVideoPlayer();
      return;
    }

    const { x, y, width, height } = this._normalizeRect(obj);
    const screen = this._worldToScreen(x, y);
    const widthPx = width * this.scale;
    const heightPx = height * this.scale;
    if (widthPx < 240 || heightPx < 135) {
      this.closeVideoPlayer();
      return;
    }

    active.shell.style.left = `${screen.x}px`;
    active.shell.style.top = `${screen.y}px`;
    active.shell.style.width = `${widthPx}px`;
    active.shell.style.height = `${heightPx}px`;
    active.shell.classList.toggle("video-player-shell--controls-below", screen.y < 54);
  }

  pastePlainText(text) {
    if (!text) return;

    const rect = this.canvas.getBoundingClientRect();
    const sx = rect.width / 2;
    const sy = rect.height / 2;

    const { x: wx, y: wy } = this._screenToWorld(sx, sy);

    const id = this._newEntityId("object");
    const width = 260;
    const height = 80;

    const d = this.textDefaults || {};
    const fontSize = d.fontSize || 16;
    const fontFamily = d.fontFamily || "system-ui";
    const bold = !!d.bold;
    const textColor = d.color || "#111827";
    const textAlign = d.align || "left";

    const obj = {
      id,
      kind: "text",
      x: wx - width / 2,
      y: wy - height / 2,
      width,
      height,
      text,
      fontSize,
      fontFamily,
      bold,
      textColor,
      textAlign,
      fill: "transparent",
      stroke: "transparent",
      strokeWidth: 2
    };


    this._addObject(obj);
    this.render();
    this._openTextEditorForObject(obj);
  }

  pasteLink(url) {
    const safeUrl = normalizeHttpUrl(url);
    if (!safeUrl) return null;

    const youtube = parseYouTubeUrl(safeUrl);
    if (youtube) {
      this.pasteYouTube(youtube);
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    const sx = rect.width / 2;
    const sy = rect.height / 2;

    const { x: wx, y: wy } = this._screenToWorld(sx, sy);

    const id = this._newEntityId("object");
    const width = 260;
    const height = 40;

    const obj = {
      id,
      kind: "link",
      x: wx - width / 2,
      y: wy - height / 2,
      width,
      height,
      text: safeUrl,
      url: safeUrl,
      fontSize: 16,
      fontFamily: "system-ui",
      bold: false
    };

    this._addObject(obj);
    this.render();
    return obj;
  }

  pasteYouTube({ videoId, startSeconds = 0, canonicalUrl = "" } = {}) {
    const embedUrl = buildYouTubeEmbedUrl(videoId, startSeconds);
    if (!embedUrl) return null;

    const rect = this.canvas.getBoundingClientRect();
    const sx = rect.width / 2;
    const sy = rect.height / 2;
    const { x: wx, y: wy } = this._screenToWorld(sx, sy);
    const visibleWorldWidth = Math.max(200, (rect.width - 64) / this.scale);
    const width = Math.min(480, visibleWorldWidth);
    const height = Math.max(200, width * 9 / 16);
    const obj = {
      id: this._newEntityId("object"),
      kind: "youtube",
      x: wx - width / 2,
      y: wy - height / 2,
      width,
      height,
      videoId,
      url: canonicalUrl || `https://www.youtube.com/watch?v=${videoId}`,
      startSeconds: Math.max(0, Math.floor(Number(startSeconds) || 0)),
      rotation: 0,
    };

    this._normalizeYouTubeObject(obj);
    this._addObject(obj);
    if (this.onAction) this.onAction({ type: "object", object: obj });
    this.render();
    return obj;
  }

  async pasteImageBlob(blob) {
    if (!blob) return;

    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = url;
      });

      const rect = this.canvas.getBoundingClientRect();
      const sx = rect.width / 2;
      const sy = rect.height / 2;
      const { x: wx, y: wy } = this._screenToWorld(sx, sy);

      const maxWidth = 800;
      let w = img.width;
      let h = img.height;
      if (w > maxWidth) {
        const scale = maxWidth / w;
        w = w * scale;
        h = h * scale;
      }

      const id = this._newEntityId("object");
      const obj = {
        id,
        kind: "image",
        x: wx - w / 2,
        y: wy - h / 2,
        width: w,
        height: h,
        image: img
      };

      this._addObject(obj);
      if (this.onAction) {
        this.onAction({ type: "object", object: obj });
      }
      this.render();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async pasteAudioBlob(blob, { fileName = "" } = {}) {
    return this.pasteVideoBlob(blob, { fileName, mediaKind: "audio" });
  }

  async pasteVideoBlob(blob, { fileName = "", mediaKind = "video" } = {}) {
    const isAudio = mediaKind === "audio";
    const mediaLabel = isAudio ? "音声" : "動画";
    if (!blob) return null;
    assertMediaSize(blob, fileName || mediaLabel);
    const extensionTypes = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", aac: "audio/aac", flac: "audio/flac" };
    const mimeType = String(blob.type || (isAudio ? extensionTypes[fileName.split(".").pop().toLowerCase()] : "") || "").toLowerCase();
    if (!blob.type && mimeType) blob = new Blob([blob], { type: mimeType });
    const probe = document.createElement(isAudio ? "audio" : "video");
    if (mimeType && probe.canPlayType && !probe.canPlayType(mimeType)) {
      throw new Error(`この${mediaLabel}形式はブラウザで再生できません。別の形式をお試しください。`);
    }

    const objectUrl = URL.createObjectURL(blob);
    try {
      const metadata = await new Promise((resolve, reject) => {
        const video = document.createElement(isAudio ? "audio" : "video");
        const cleanup = () => {
          clearTimeout(timeout);
          video.removeAttribute("src");
          video.load();
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error(`${mediaLabel}の読み込みがタイムアウトしました。もう一度お試しください。`));
        }, 15000);
        video.preload = "metadata";
        video.muted = true;
        video.playsInline = true;
        video.addEventListener("loadedmetadata", () => {
          const dimensions = {
            width: isAudio ? 400 : Math.max(1, video.videoWidth || 16),
            height: isAudio ? 180 : Math.max(1, video.videoHeight || 9),
          };
          cleanup();
          resolve(dimensions);
        }, { once: true });
        video.addEventListener("error", () => {
          cleanup();
          reject(new Error(`${mediaLabel}を読み込めませんでした。別の形式をお試しください。`));
        }, { once: true });
        video.src = objectUrl;
      });

      const rect = this.canvas.getBoundingClientRect();
      const { x: wx, y: wy } = this._screenToWorld(rect.width / 2, rect.height / 2);
      const visibleWorldWidth = Math.max(240, (rect.width - 96) / this.scale);
      const visibleWorldHeight = Math.max(135, (rect.height - 120) / this.scale);
      const aspect = metadata.width / metadata.height;
      let width = Math.min(isAudio ? 400 : 640, visibleWorldWidth);
      let height = width / aspect;
      if (height > visibleWorldHeight) {
        height = visibleWorldHeight;
        width = height * aspect;
      }

      const obj = {
        id: this._newEntityId("object"),
        kind: isAudio ? "audio" : "video",
        x: wx - width / 2,
        y: wy - height / 2,
        width,
        height,
        rotation: 0,
        fileName: String(fileName || mediaLabel).slice(0, 160),
        assetKey: this._newAssetKey(),
        assetPath: null,
        assetMimeType: mimeType || (isAudio ? "audio/mpeg" : "video/mp4"),
        assetSizeBytes: Number(blob.size) || 0,
        videoWidth: metadata.width,
        videoHeight: metadata.height,
        videoObjectUrl: objectUrl,
      };

      this._normalizeVideoObject(obj);
      this._assetObjectUrls.add(objectUrl);
      this._addObject(obj);
      if (this.onAction) this.onAction({ type: "refresh" });
      this.render();
      return obj;
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  }

  exportPngDataUrl() {
    return this.canvas.toDataURL("image/png");
  }

  drawToTargetCanvas(targetCanvas) {
    const tctx = targetCanvas.getContext("2d");
    tctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
    tctx.drawImage(this.canvas, 0, 0, targetCanvas.width, targetCanvas.height);
  }

  get _zoomPercentText() {
    // 大きなノートを全体表示しているときは小数第1位まで表示する。
    return (this.scale * 100).toFixed(this.scale < MIN_ZOOM ? 1 : 0);
  }

  get zoomLabel() {
    return this._zoomPercentText + "%";
  }

  zoomByStep(direction) {
    // ピンチ後も表示中の値を基準に、押した方向の次の10％刻みへ進める。
    const step = Number(this._zoomPercentText) / BUTTON_ZOOM_STEP_PERCENT;
    const next = direction > 0 ? Math.floor(step) + 1 : Math.ceil(step) - 1;
    // offset と入力座標は CSS px。内部解像度を使うと高 DPI で中心がずれる。
    const { width, height } = this.canvas.getBoundingClientRect();
    this._zoomAtScreenPoint(width / 2, height / 2, next * BUTTON_ZOOM_STEP_PERCENT / 100);
  }

  // ★ 修正：色と配置も変更できるように拡張
  setSelectedTextStyle({ fontSize, fontFamily, bold, color, align, writingMode, showWordCount,
    borderVisible, borderColor, borderWidth, borderStyle } = {}) {
    if (!this.selectedObj) return;
    if (!["text", "sticky", "link"].includes(this.selectedObj.kind)) return;

    if (fontSize != null) this.selectedObj.fontSize = fontSize;
    if (fontFamily) this.selectedObj.fontFamily = fontFamily;
    if (typeof bold === "boolean") this.selectedObj.bold = bold;
    if (color) this.selectedObj.textColor = color;
    if (align) this.selectedObj.textAlign = align;
    const obj = this.selectedObj;
    const before = { showWordCount: !!obj.showWordCount, writingMode: obj.writingMode || "horizontal-tb",
      borderVisible: !!obj.borderVisible, borderColor: obj.borderColor || "#111827",
      borderWidth: obj.borderWidth || 2, borderStyle: obj.borderStyle || "solid",
      width: obj.width, height: obj.height };
    if (["text", "sticky"].includes(obj.kind) && typeof showWordCount === "boolean") obj.showWordCount = showWordCount;
    if (["text", "sticky"].includes(obj.kind) && ["horizontal-tb", "vertical-rl"].includes(writingMode)) {
      obj.writingMode = writingMode;
      if (writingMode !== before.writingMode) this._autoResizeTextObject(obj);
    }
    if (obj.kind === "text") {
      if (typeof borderVisible === "boolean") obj.borderVisible = borderVisible;
      if (borderColor) obj.borderColor = borderColor;
      if (borderWidth != null) obj.borderWidth = Math.max(1, Math.min(12, Number(borderWidth) || 2));
      if (["solid", "dashed", "dotted"].includes(borderStyle)) obj.borderStyle = borderStyle;
    }
    if (Object.keys(before).some(key => (obj[key] ?? before[key]) !== before[key])) {
      this.history.push({ kind: "text-appearance", object: obj, before });
    }
    if (this.editingObj === obj) {
      this._applyTextEditorLayout(obj);
      this._updateTextCountLabel();
    }

    this.render();
    this._notifyObjectStyleChanges([this.selectedObj]);
    this._fireSelectionChange();
  }


  // ★ 追加：テキストツールのデフォルトスタイルを更新
  setTextDefaults({ fontSize, fontFamily, bold, color, align, writingMode,
    borderVisible, borderColor, borderWidth, borderStyle } = {}) {
    if (!this.textDefaults) {
      this.textDefaults = {};
    }
    if (fontSize != null) this.textDefaults.fontSize = fontSize;
    if (fontFamily) this.textDefaults.fontFamily = fontFamily;
    if (typeof bold === "boolean") this.textDefaults.bold = bold;
    if (color) this.textDefaults.color = color;
    if (align) this.textDefaults.align = align;
    if (["horizontal-tb", "vertical-rl"].includes(writingMode)) this.textDefaults.writingMode = writingMode;
    if (typeof borderVisible === "boolean") this.textDefaults.borderVisible = borderVisible;
    if (borderColor) this.textDefaults.borderColor = borderColor;
    if (borderWidth != null) this.textDefaults.borderWidth = Math.max(1, Math.min(12, Number(borderWidth) || 2));
    if (["solid", "dashed", "dotted"].includes(borderStyle)) this.textDefaults.borderStyle = borderStyle;
  }

  setSelectedStickyColor(color) {
    if (!color) return;
    this.stickyColor = color;
    const targets = this.multiSelectedObjects && this.multiSelectedObjects.length
      ? this.multiSelectedObjects
      : (this.selectedObj ? [this.selectedObj] : []);

    targets.forEach(o => {
      if (!o) return;
      if (o.kind === "sticky") {
        o.fill = color;
        o.stroke = color;
      }
    });
    this.render();
    this._notifyObjectStyleChanges(targets.filter(o => o?.kind === "sticky"));
  }

  _encodeImageForExport(source, logicalWidth, logicalHeight, maxSize = MAX_IMAGE_EXPORT_SIZE) {
    if (!source || !logicalWidth || !logicalHeight) return null;

    const absW = Math.max(1, Math.abs(logicalWidth));
    const absH = Math.max(1, Math.abs(logicalHeight));
    const longest = Math.max(absW, absH);
    const scale = longest > maxSize ? maxSize / longest : 1;

    const outW = Math.max(1, Math.round(absW * scale));
    const outH = Math.max(1, Math.round(absH * scale));

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");

    try {
      ctx.drawImage(source, 0, 0, outW, outH);
    } catch (e) {
      return null;
    }

    const dataUrl = c.toDataURL("image/jpeg", IMAGE_EXPORT_QUALITY);
    return { dataUrl, width: outW, height: outH };
  }

  _encodePdfPageForExport(source, maxSize = PDF_EXPORT_MAX_SIZE) {
    if (!source) return null;

    const sourceWidth = Number(source.naturalWidth || source.videoWidth || source.width || 0);
    const sourceHeight = Number(source.naturalHeight || source.videoHeight || source.height || 0);
    if (!sourceWidth || !sourceHeight) return null;

    const longest = Math.max(sourceWidth, sourceHeight);
    const scale = longest > maxSize ? maxSize / longest : 1;
    const outW = Math.max(1, Math.round(sourceWidth * scale));
    const outH = Math.max(1, Math.round(sourceHeight * scale));

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    try {
      ctx.drawImage(source, 0, 0, outW, outH);
    } catch (e) {
      return null;
    }

    const pngDataUrl = c.toDataURL("image/png");
    const webpDataUrl = c.toDataURL("image/webp", PDF_WEBP_QUALITY);
    const webpSupported = webpDataUrl.startsWith("data:image/webp");
    const dataUrl = webpSupported && webpDataUrl.length < pngDataUrl.length
      ? webpDataUrl
      : pngDataUrl;

    return { dataUrl, width: outW, height: outH };
  }

  exportBoardData() {
    this._syncActivePage();
    const clone = value => {
      if (typeof structuredClone === "function") return structuredClone(value);
      return JSON.parse(JSON.stringify(value));
    };
    return {
      version: 3,
      activePageId: this.activePageId,
      pages: this.pages.map(page => ({
        id: page.id,
        name: page.name,
        boardData: clone(page.boardData || this._blankPageData())
      }))
    };
  }

  _exportSinglePageData() {
    const strokes = this.strokes.map(st => ({
      // ★ 追加：ストロークIDもエクスポート
      id: st.id != null ? st.id : null,
      type: st.type || "pen",
      color: st.color || this.penColor,
      width: st.width || this.penWidth,
      points: (st.points || []).map(p => ({ x: p.x, y: p.y })),
      groupId: st.groupId || null,
      locked: !!st.locked,
      isTeacherAnnotation: !!st.isTeacherAnnotation
    }));

    const objects = this.objects.map(o => {
      const base = {
        id: o.id,
        kind: o.kind,
        x: o.x,
        y: o.y,
        width: o.width,
        height: o.height,
        groupId: o.groupId || null,
        locked: !!o.locked,
        isTeacherAnnotation: !!o.isTeacherAnnotation
      };

      // 回転角（ラジアン）
      if (o.rotation != null) {
        base.rotation = o.rotation;
      }

      for (const key of ["curve", "curveAxis", "shapeVertices", "arcStart", "arcSweep"]) {
        if (o[key] != null) base[key] = JSON.parse(JSON.stringify(o[key]));
      }

      if (o.kind === "text" || o.kind === "sticky" || o.kind === "link") {
        base.text = o.text || "";
        base.fontSize = o.fontSize || 16;
        base.fontFamily = o.fontFamily || "system-ui";
        base.bold = !!o.bold;
        base.textAlign = o.textAlign || "left";
        if (o.kind !== "link") base.showWordCount = !!o.showWordCount;
        if (o.kind !== "link") base.writingMode = o.writingMode || "horizontal-tb";
        if (o.kind === "text") {
          base.borderVisible = !!o.borderVisible;
          base.borderColor = o.borderColor || "#111827";
          base.borderWidth = o.borderWidth || 2;
          base.borderStyle = o.borderStyle || "solid";
        }
        if (o.textColor) {
          base.textColor = o.textColor;
        }
      }


      if (o.fill !== undefined) base.fill = o.fill;
      if (o.stroke !== undefined) base.stroke = o.stroke;
      if (o.strokeWidth != null) base.strokeWidth = o.strokeWidth;

      if (o.kind === "link") {
        base.url = o.url || o.text || "";
      }

      if (o.kind === "youtube") {
        this._normalizeYouTubeObject(o);
        base.videoId = o.videoId || "";
        base.url = o.url || "";
        base.startSeconds = Math.max(0, Math.floor(Number(o.startSeconds) || 0));
      }

      if (o.kind === "video" || o.kind === "audio") {
        this._normalizeVideoObject(o);
        base.fileName = o.fileName;
        base.assetKey = o.assetKey;
        base.assetPath = o.assetPath || null;
        base.assetMimeType = o.assetMimeType;
        base.assetSizeBytes = o.assetSizeBytes || 0;
        base.videoWidth = o.videoWidth || 0;
        base.videoHeight = o.videoHeight || 0;
        if (o.videoObjectUrl) base.videoObjectUrl = o.videoObjectUrl;
      }

      if (o.kind === "stamp") {
        base.stampKey = o.stampKey || this.currentStampType || "star-yellow";
      }

      if (o.kind === "table") {
        this._normalizeTableObject(o);
        base.rows = o.rows;
        base.cols = o.cols;
        base.colWidths = [...o.colWidths];
        base.rowHeights = [...o.rowHeights];
        base.cells = JSON.parse(JSON.stringify(o.cells));
      }

      if (o.kind === "timer") {
        const timer = normalizeTimerFields(o);
        base.timerDurationSeconds = timer.timerDurationSeconds;
        base.timerRemainingSeconds = getTimerRemainingSeconds(o);
        base.timerState = timer.timerState;
        base.timerEndAt = timer.timerEndAt;
        base.timerAlarmActive = timer.timerAlarmActive;
      }

      if (o.kind === "triangle" && o.points) {
        base.points = (o.points || []).map(p => ({ x: p.x, y: p.y }));
      }

      if (o.kind === "tri-prism" || o.kind === "rect-prism" || o.kind === "cylinder") {
        if (o.depth != null) base.depth = o.depth;
      }

      if (o.kind === "image") {
        o.assetKey = o.assetKey || this._newAssetKey();
        base.assetKey = o.assetKey;
        if (o.sourceType === "pdf-page") {
          base.sourceType = "pdf-page";
        }

        if (o.assetPath) {
          base.assetPath = o.assetPath;
          base.assetMimeType = o.assetMimeType || "";
          base.assetSizeBytes = o.assetSizeBytes || 0;
          if (o.imageObjectUrl) base.imageObjectUrl = o.imageObjectUrl;
          base.imageWidth = o.imageWidth || o.image?.naturalWidth || o.image?.width || 0;
          base.imageHeight = o.imageHeight || o.image?.naturalHeight || o.image?.height || 0;
          return base;
        }

        if (!o.image) return base;

        let encoded = null;
        if (o.sourceType === "pdf-page" && o.cachedImageDataUrl) {
          encoded = {
            dataUrl: o.cachedImageDataUrl,
            width: o.cachedImageWidth || o.image.naturalWidth || o.image.width,
            height: o.cachedImageHeight || o.image.naturalHeight || o.image.height
          };
        } else if (o.sourceType === "pdf-page") {
          encoded = this._encodePdfPageForExport(o.image, PDF_EXPORT_MAX_SIZE);
          if (encoded) {
            o.cachedImageDataUrl = encoded.dataUrl;
            o.cachedImageWidth = encoded.width;
            o.cachedImageHeight = encoded.height;
          }
        } else {
          encoded = this._encodeImageForExport(
            o.image,
            o.width,
            o.height,
            MAX_IMAGE_EXPORT_SIZE
          );
        }
        if (encoded) {
          base.imageDataUrl = encoded.dataUrl;
          base.imageWidth = encoded.width;
          base.imageHeight = encoded.height;
        }
      }

      return base;
    });

    let background = null;
    if (this.bgCanvas.width > 0 && this.bgCanvas.height > 0 && this.backgroundAsset?.assetPath) {
      background = {
        assetKey: this.backgroundAsset.assetKey,
        assetPath: this.backgroundAsset.assetPath,
        assetMimeType: this.backgroundAsset.assetMimeType || "",
        assetSizeBytes: this.backgroundAsset.assetSizeBytes || 0,
        objectUrl: this.backgroundAsset.objectUrl || undefined,
        width: this.bgCanvas.width,
        height: this.bgCanvas.height,
      };
    } else if (this.bgCanvas.width > 0 && this.bgCanvas.height > 0) {
      const encodedBg = this._encodeImageForExport(
        this.bgCanvas,
        this.bgCanvas.width,
        this.bgCanvas.height,
        MAX_IMAGE_EXPORT_SIZE
      );
      if (encodedBg) {
        background = {
          assetKey: this.backgroundAsset?.assetKey || this._newAssetKey(),
          dataUrl: encodedBg.dataUrl,
          width: encodedBg.width,
          height: encodedBg.height
        };
        this.backgroundAsset = {
          assetKey: background.assetKey,
          assetPath: null,
          assetMimeType: "image/jpeg",
        };
      }
    }

    return {
      version: 3,
      backgroundStyle: this.backgroundStyle,
      scale: this.scale,
      offsetX: this.offsetX,
      offsetY: this.offsetY,
      nextObjectId: this.nextObjectId,
      strokes,
      objects,
      background
    };
  }


  importBoardData(data) {
    if (!data) return;

    const incomingObjectUrls = this._collectAssetObjectUrls(data);
    this._releaseAssetObjectUrls(incomingObjectUrls);
    this._ensureBoardAssetKeys(data);
    this._registerAssetObjectUrls(data);

    const rawPages = Array.isArray(data.pages) && data.pages.length
      ? data.pages
      : [{ id: "page-1", name: "ページ 1", boardData: data }];
    this.pages = rawPages.map((page, index) => ({
      id: page.id || `page-${index + 1}`,
      name: String(page.name || `ページ ${index + 1}`).trim() || `ページ ${index + 1}`,
      boardData: page.boardData || this._blankPageData()
    }));
    this._pageCounter = this.pages.length;
    this.activePageId = this.pages.some(page => page.id === data.activePageId)
      ? data.activePageId
      : this.pages[0].id;
    const activePage = this.pages.find(page => page.id === this.activePageId);
    this._importSinglePageData(activePage.boardData, { preserveDirty: true });
    this.changeRevision += 1;
    this.savedRevision = this.changeRevision;
    this.isBoardDirty = false;
    if (this.onDirtyChange) this.onDirtyChange(false);
    this._notifyPages();
  }

  restoreBoardDraft(data) {
    if (!data) return;
    this.importBoardData(data);
    // 再読み込み前の下書きは、復元後も「未保存」のまま扱う。
    this._markDirty();
  }

  _importSinglePageData(data, options = {}) {
    this.laserTrail?.clear();
    if (!data) return;
    this.fitOnResize = false;
    this.textPlacement = null;

    this.backgroundStyle = ["grid", "ruled", "blank"].includes(data.backgroundStyle) ? data.backgroundStyle : "grid";
    this.showGrid = !this._hidePagePattern && this.backgroundStyle !== "blank";
    this.onBackgroundStyleChange?.(this.backgroundStyle);
    this.scale = data.scale != null ? data.scale : 1;
    this.offsetX = data.offsetX != null ? data.offsetX : 0;
    this.offsetY = data.offsetY != null ? data.offsetY : 0;
    this.fittedScale = this.scale;
    this.hasManualView = this.scale !== 1 || this.offsetX !== 0 || this.offsetY !== 0;
    this.onZoomChange?.();
    this.nextObjectId = data.nextObjectId != null ? data.nextObjectId : 1;

    const hydrated = this._hydrateBoardData(data);
    this.strokes = hydrated.strokes;
    this.objects = hydrated.objects;

    // ★ 追加：既存ストロークの最大IDを見て nextStrokeId を進める
    let maxStrokeId = 0;
    for (const st of this.strokes) {
      if (typeof st.id === "number" && st.id > maxStrokeId) {
        maxStrokeId = st.id;
      }
    }
    this.nextStrokeId = Math.max(this.nextStrokeId || 1, maxStrokeId + 1);

    const backgroundSource = data.background?.objectUrl || data.background?.dataUrl || "";
    if (data.background && (backgroundSource || data.background.assetPath)) {
      this.backgroundAsset = {
        assetKey: data.background.assetKey || this._newAssetKey(),
        assetPath: data.background.assetPath || null,
        assetMimeType: data.background.assetMimeType || "",
        assetSizeBytes: data.background.assetSizeBytes || 0,
        objectUrl: data.background.objectUrl || null,
      };
      this.bgCanvas.width = Math.max(0, Number(data.background.width) || 0);
      this.bgCanvas.height = Math.max(0, Number(data.background.height) || 0);
      if (backgroundSource) {
        const bgImg = new Image();
        this._backgroundLoadPromise = new Promise(resolve => {
          bgImg.onload = () => {
            this.bgCanvas.width = data.background.width || bgImg.width;
            this.bgCanvas.height = data.background.height || bgImg.height;
            this.bgCtx.clearRect(0, 0, this.bgCanvas.width, this.bgCanvas.height);
            this.bgCtx.drawImage(bgImg, 0, 0, this.bgCanvas.width, this.bgCanvas.height);
            this.render();
            resolve();
          };
          bgImg.onerror = () => resolve();
        });
        bgImg.src = backgroundSource;
      } else {
        this._backgroundLoadPromise = Promise.resolve();
      }
    } else {
      this.bgCanvas.width = 0;
      this.bgCanvas.height = 0;
      this.backgroundAsset = null;
      this._backgroundLoadPromise = Promise.resolve();
    }

    this.history = [];
    this.redoHistory = [];
    this._notifyHistoryChange();
    this._setSelected(null);
    // ★ 追加：読み込んだ直後は「保存済み」とみなす
    if (!options.preserveDirty) {
      this.isBoardDirty = false;
      if (this.onDirtyChange) this.onDirtyChange(false);
    }
    this.render();
  }


  _hydrateBoardData(data) {
    const strokes = (data.strokes || []).map(st => {
      const stroke = {
        // ★ 追加：保存されていたIDを復元
        id: st.id != null ? st.id : null,
        type: st.type || "pen",
        color: st.color || this.penColor,
        width: st.width || this.penWidth,
        points: (st.points || []).map(p => ({ x: p.x, y: p.y })),
        groupId: st.groupId || null,
        locked: !!st.locked,
        isTeacherAnnotation: !!st.isTeacherAnnotation
      };
      return stroke;
    });

    const objects = (data.objects || []).map(o => {
      const obj = {
        id: o.id,
        kind: o.kind,
        x: o.x,
        y: o.y,
        width: o.width,
        height: o.height,
        groupId: o.groupId || null,
        locked: !!o.locked,
        isTeacherAnnotation: !!o.isTeacherAnnotation
      };

      // ★ 追加：回転角（なければ 0）
      obj.rotation = o.rotation != null ? o.rotation : 0;


      if (o.kind === "text" || o.kind === "sticky" || o.kind === "link") {
        obj.text = o.text || "";
        obj.fontSize = o.fontSize || 16;
        obj.fontFamily = o.fontFamily || "system-ui";
        obj.bold = !!o.bold;
        obj.textAlign = o.textAlign || "left";
        obj.textColor = o.textColor || null;
        if (o.kind !== "link") obj.showWordCount = !!o.showWordCount;
        if (o.kind !== "link") obj.writingMode = o.writingMode === "vertical-rl" ? "vertical-rl" : "horizontal-tb";
        if (o.kind === "text") {
          obj.borderVisible = !!o.borderVisible;
          obj.borderColor = o.borderColor || "#111827";
          obj.borderWidth = Math.max(1, Math.min(12, Number(o.borderWidth) || 2));
          obj.borderStyle = ["dashed", "dotted"].includes(o.borderStyle) ? o.borderStyle : "solid";
        }
      }


      if (o.fill !== undefined) {
        obj.fill = o.fill;
      } else if (o.kind === "sticky") {
        obj.fill = "#FEF3C7";
      } else {
        obj.fill = "transparent";
      }

      if (o.stroke !== undefined) {
        obj.stroke = o.stroke;
      } else if (o.kind === "sticky") {
        obj.stroke = "#FBBF24";
      } else {
        obj.stroke = "transparent";
      }

      for (const key of ["curve", "curveAxis", "shapeVertices", "arcStart", "arcSweep"]) {
        if (o[key] != null) obj[key] = JSON.parse(JSON.stringify(o[key]));
      }

      obj.strokeWidth = o.strokeWidth != null ? o.strokeWidth : 2;

      if (o.kind === "link") {
        obj.url = normalizeHttpUrl(o.url || o.text || "");
      }

      if (o.kind === "youtube") {
        obj.videoId = o.videoId || "";
        obj.url = o.url || "";
        obj.startSeconds = Math.max(0, Math.floor(Number(o.startSeconds) || 0));
        this._normalizeYouTubeObject(obj);
      }

      if (o.kind === "video" || o.kind === "audio") {
        obj.fileName = o.fileName;
        obj.assetKey = o.assetKey || this._newAssetKey();
        obj.assetPath = o.assetPath || null;
        obj.assetMimeType = o.assetMimeType;
        obj.assetSizeBytes = o.assetSizeBytes || 0;
        obj.videoWidth = o.videoWidth || 0;
        obj.videoHeight = o.videoHeight || 0;
        obj.videoObjectUrl = o.videoObjectUrl || o.videoDataUrl || "";
        this._normalizeVideoObject(obj);
      }

      if (o.kind === "stamp") {
        obj.stampKey = o.stampKey || "star-yellow";
      }

      if (o.kind === "table") {
        obj.rows = o.rows;
        obj.cols = o.cols;
        obj.colWidths = Array.isArray(o.colWidths) ? [...o.colWidths] : [];
        obj.rowHeights = Array.isArray(o.rowHeights) ? [...o.rowHeights] : [];
        obj.cells = Array.isArray(o.cells) ? JSON.parse(JSON.stringify(o.cells)) : [];
        this._normalizeTableObject(obj);
      }

      if (o.kind === "timer") {
        Object.assign(obj, normalizeTimerFields(o));
      }

      if (o.kind === "triangle" && o.points) {
        obj.points = (o.points || []).map(p => ({ x: p.x, y: p.y }));
      }

      if (o.kind === "tri-prism" || o.kind === "rect-prism" || o.kind === "cylinder") {
        obj.depth = o.depth != null ? o.depth : 40;
      }

      if (o.kind === "image") {
        obj.sourceType = o.sourceType === "pdf-page" ? "pdf-page" : null;
        obj.assetKey = o.assetKey || this._newAssetKey();
        obj.assetPath = o.assetPath || null;
        obj.assetMimeType = o.assetMimeType || "";
        obj.assetSizeBytes = o.assetSizeBytes || 0;
        obj.imageWidth = o.imageWidth || 0;
        obj.imageHeight = o.imageHeight || 0;
        obj.imageObjectUrl = o.imageObjectUrl || null;
        const imageSource = o.imageObjectUrl || o.imageDataUrl || "";
        if (imageSource) {
          const img = new Image();
          img.onload = () => this.render();
          img.onerror = () => {
            if (obj.image === img) obj.image = null;
            this.render();
          };
          obj.image = img;
          img.src = imageSource;
          if (obj.sourceType === "pdf-page" && o.imageDataUrl) {
            obj.cachedImageDataUrl = o.imageDataUrl;
            obj.cachedImageWidth = o.imageWidth || 0;
            obj.cachedImageHeight = o.imageHeight || 0;
          }
        } else {
          obj.image = null;
        }
      }

      return obj;
    });

    return { strokes, objects };
  }


  _screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale
    };
  }

  _worldToScreen(wx, wy) {
    return {
      x: wx * this.scale + this.offsetX,
      y: wy * this.scale + this.offsetY
    };
  }

  _requestViewRender() {
    this.hasManualView = true;
    // 入力はすべて反映し、重いノート画像を含む再描画は各フレームに一度だけ行う。
    if (this.viewFrame != null) return;
    this.viewFrame = requestAnimationFrame(() => {
      this.viewFrame = null;
      this.render();
    });
  }

  _zoomAtScreenPoint(sx, sy, targetScale, anchor = this._screenToWorld(sx, sy)) {
    // 高解像度のノートの全体表示や「生徒と同じ表示」は通常の範囲を超えることがある。
    const min = Math.min(MIN_ZOOM, this.fittedScale ?? 1);
    const max = Math.max(MAX_ZOOM, this.fittedScale ?? 1);
    const scale = Math.min(max, Math.max(min, targetScale));
    const changed = scale !== this.scale;
    const x = sx - anchor.x * scale;
    const y = sy - anchor.y * scale;
    if (!changed && Math.abs(x - this.offsetX) < 1e-8 && Math.abs(y - this.offsetY) < 1e-8) return;
    this.scale = scale;
    this.offsetX = x;
    this.offsetY = y;
    if (changed) this.onZoomChange?.();
    this._requestViewRender();
  }

  _panBy(dx, dy) {
    if (!dx && !dy) return;
    this.offsetX += dx;
    this.offsetY += dy;
    this._requestViewRender();
  }


  _addStroke(stroke) {
    // ★ 追加：IDがなければ採番
    if (stroke.id == null) {
      stroke.id = this._newEntityId("stroke");
    }

    if (this.isTeacherMode) {
      stroke.isTeacherAnnotation = true;
    }

    this.strokes.push(stroke);
    this.history.push({ kind: "stroke", stroke });

    // ★ 追加：変更フラグを立てる
    this._markDirty();
  }

  _addObject(obj) {
    if (["image", "video", "audio"].includes(obj?.kind) && !obj.assetKey) {
      obj.assetKey = this._newAssetKey();
    }
    if (this.isTeacherMode) {
      obj.isTeacherAnnotation = true;
    }
    this.objects.push(obj);
    this.history.push({ kind: "object", id: obj.id });
    this._setSelected(obj);

    // ★ 追加：変更フラグを立てる
    this._markDirty();
  }

  // ★ 修正：スタンプの混入コードを削除し、純粋にストローク削除だけにする
  // ★ 教員モードの消しゴムでストロークを削除 → 他クライアントにも同期
  _deleteStroke(stroke) {
    const idx = this.strokes.indexOf(stroke);
    if (idx !== -1) {
      const removed = this.strokes.splice(idx, 1)[0];
      this.history.push({ kind: "delete-stroke", stroke: removed, index: idx });

      // ★ 追加：変更フラグを立てる
      this._markDirty();

      // Student and teacher erasers share the same deletion notification.
      if (this.onAction && removed && removed.id != null) {
        this.onAction({ type: "delete-stroke", strokeId: removed.id });
      }
    }
  }


  _hitTestObject(wx, wy) {
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const o = this.objects[i];
      const { x, y, width, height } = this._normalizeRect(o);
      if (wx >= x && wx <= x + width && wy >= y && wy <= y + height) {
        return o;
      }
    }
    return null;
  }

  _hitTestStroke(wx, wy) {
    const point = { x: wx, y: wy };
    const threshold = 6 / this.scale;

    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const stroke = this.strokes[i];
      if (strokeIntersectsPath(stroke, point, point, threshold)) return stroke;
    }
    return null;
  }

  _eraseStrokesAlongPath(pathStart, pathEnd, teacherOnly = false) {
    const eraserRadius = this.eraserWidth / (2 * this.scale);
    const hits = this.strokes.filter(stroke => {
      if (teacherOnly && !stroke.isTeacherAnnotation) return false;
      if (this.touchErasures?.strokes.has(stroke)) return false;
      return strokeIntersectsPath(stroke, pathStart, pathEnd, eraserRadius);
    });

    if (this.touchErasures) hits.forEach(stroke => this.touchErasures.strokes.add(stroke));
    else hits.forEach(stroke => this._deleteStroke(stroke));
    return hits.length > 0;
  }

  _deleteObject(object) {
    const index = this.objects.indexOf(object);
    if (index < 0 || object.locked) return;
    this.objects.splice(index, 1);
    this.history.push({ kind: "delete-object", object, index });
    if (this.multiSelectedObjects.includes(object)) this._setSelected(null);
    this._markDirty();
    this.onAction?.({ type: "delete", objectId: object.id });
  }

  _getStrokeBounds(stroke) {
    const points = stroke?.points || [];
    if (!points.length) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }

    // A single click or a perfectly horizontal/vertical stroke still needs a
    // usable rectangle and four distinct resize handles.
    const minSpan = Math.max(1 / this.scale, (Number(stroke.width) || 1) / 2);
    if (maxX - minX < minSpan) {
      const centerX = (minX + maxX) / 2;
      minX = centerX - minSpan / 2;
      maxX = centerX + minSpan / 2;
    }
    if (maxY - minY < minSpan) {
      const centerY = (minY + maxY) / 2;
      minY = centerY - minSpan / 2;
      maxY = centerY + minSpan / 2;
    }

    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  _getSingleSelectedStroke() {
    if (
      this.multiSelectedObjects?.length ||
      this.multiSelectedStrokes?.length !== 1
    ) {
      return null;
    }
    return this.multiSelectedStrokes[0] || null;
  }

  _isInsideSelectedStrokeBounds(wx, wy) {
    const stroke = this._getSingleSelectedStroke();
    const bounds = this._getStrokeBounds(stroke);
    return !!(
      stroke &&
      !stroke.locked &&
      bounds &&
      wx >= bounds.x &&
      wx <= bounds.x + bounds.width &&
      wy >= bounds.y &&
      wy <= bounds.y + bounds.height
    );
  }

  _startStrokeTransform(stroke, handle, wx, wy) {
    const bounds = this._getStrokeBounds(stroke);
    if (!bounds) return false;

    const entry = {
      stroke,
      points: stroke.points.map(point => ({ x: point.x, y: point.y })),
      width: Number(stroke.width) || 1
    };

    if (handle === "rotate") {
      const cx = bounds.x + bounds.width / 2;
      const cy = bounds.y + bounds.height / 2;
      this.dragStart = {
        mode: "stroke-rotate",
        cx,
        cy,
        startPointerAngle: Math.atan2(wy - cy, wx - cx),
        strokes: [entry]
      };
      return true;
    }

    let anchorX = bounds.x;
    let anchorY = bounds.y;
    if (handle === "nw") {
      anchorX = bounds.x + bounds.width;
      anchorY = bounds.y + bounds.height;
    } else if (handle === "ne") {
      anchorX = bounds.x;
      anchorY = bounds.y + bounds.height;
    } else if (handle === "se") {
      anchorX = bounds.x;
      anchorY = bounds.y;
    } else if (handle === "sw") {
      anchorX = bounds.x + bounds.width;
      anchorY = bounds.y;
    } else {
      return false;
    }

    this.dragStart = {
      mode: "stroke-resize",
      bounds,
      anchorX,
      anchorY,
      strokes: [entry]
    };
    return true;
  }

  _startSelectionDrag(wx, wy) {
    const objects = (this.multiSelectedObjects || [])
      .filter(obj => !obj.locked)
      .map(obj => ({
        obj,
        x: obj.x,
        y: obj.y,
        width: obj.width,
        height: obj.height,
        points: obj.points ? obj.points.map(point => ({ x: point.x, y: point.y })) : null
      }));
    const strokes = (this.multiSelectedStrokes || [])
      .filter(stroke => !stroke.locked)
      .map(stroke => ({
        stroke,
        points: stroke.points.map(point => ({ x: point.x, y: point.y })),
        width: Number(stroke.width) || 1
      }));

    // A locked item can be selected, but selection alone must not start a drag.
    if (!objects.length && !strokes.length) {
      this.isDraggingObj = false;
      this.dragStart = null;
      return false;
    }

    this.isDraggingObj = true;
    this.dragStart = { wx, wy, objects, strokes };
    return true;
  }

  fitContent({ left = 16, top = 16, right = 16, bottom = 16 } = {}) {
    const area = this.preview ? this.canvas : this.canvas.getBoundingClientRect();
    const width = area.width - left - right, height = area.height - top - bottom;
    if (width <= 0 || height <= 0) return false;
    const objects = this.bgCanvas.width && this.bgCanvas.height
      ? [...this.objects, { x: 0, y: 0, width: this.bgCanvas.width, height: this.bgCanvas.height }]
      : this.objects;
    const box = this.contentBounds(objects, this.strokes, true);
    this.fittedScale = null;
    this.hasManualView = false;
    this.fitOnResize = true;
    this.scale = box ? Math.max(this.preview ? .001 : MIN_ZOOM, Math.min(this.preview ? 2 : 1, width / box.width, height / box.height)) : 1;
    this.offsetX = box ? left + width / 2 - (box.x + box.width / 2) * this.scale : 0;
    this.offsetY = box ? top + height / 2 - (box.y + box.height / 2) * this.scale : 0;
    this._positionActiveEditor();
    this.render();
    this.onZoomChange?.();
    return true;
  }

  _getMultiSelectionBounds() {
    const objects = (this.multiSelectedObjects || []).filter(obj => !obj.locked);
    const strokes = (this.multiSelectedStrokes || []).filter(stroke => !stroke.locked);
    if (objects.length + strokes.length < 2) return null;
    return this.contentBounds(objects, strokes);
  }

  // Locked items are still relevant to positioning controls and fitting the page.
  contentBounds(objects = this.objects, strokes = this.strokes, rotated = false) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    objects.forEach(obj => {
      const bounds = this._normalizeRect(obj);
      if (rotated && obj.rotation) {
        const cos = Math.abs(Math.cos(obj.rotation)), sin = Math.abs(Math.sin(obj.rotation));
        const w = bounds.width * cos + bounds.height * sin;
        const h = bounds.height * cos + bounds.width * sin;
        bounds.x += (bounds.width - w) / 2;
        bounds.y += (bounds.height - h) / 2;
        bounds.width = w;
        bounds.height = h;
      }
      minX = Math.min(minX, bounds.x);
      minY = Math.min(minY, bounds.y);
      maxX = Math.max(maxX, bounds.x + bounds.width);
      maxY = Math.max(maxY, bounds.y + bounds.height);
    });
    strokes.forEach(stroke => {
      const bounds = this._getStrokeBounds(stroke);
      if (!bounds) return;
      minX = Math.min(minX, bounds.x);
      minY = Math.min(minY, bounds.y);
      maxX = Math.max(maxX, bounds.x + bounds.width);
      maxY = Math.max(maxY, bounds.y + bounds.height);
    });

    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
    const minSpan = Math.max(1 / this.scale, 0.01);
    if (maxX - minX < minSpan) maxX = minX + minSpan;
    if (maxY - minY < minSpan) maxY = minY + minSpan;
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      objects,
      strokes
    };
  }

  _isInsideMultiSelectionBounds(wx, wy) {
    const bounds = this._getMultiSelectionBounds();
    return !!(bounds &&
      wx >= bounds.x && wx <= bounds.x + bounds.width &&
      wy >= bounds.y && wy <= bounds.y + bounds.height);
  }

  _startMultiSelectionResize(handle) {
    const bounds = this._getMultiSelectionBounds();
    if (!bounds || !["nw", "ne", "se", "sw"].includes(handle)) return false;

    let anchorX = bounds.x;
    let anchorY = bounds.y;
    if (handle === "nw") {
      anchorX = bounds.x + bounds.width;
      anchorY = bounds.y + bounds.height;
    } else if (handle === "ne") {
      anchorX = bounds.x;
      anchorY = bounds.y + bounds.height;
    } else if (handle === "sw") {
      anchorX = bounds.x + bounds.width;
      anchorY = bounds.y;
    }

    this.dragStart = {
      mode: "multi-selection-resize",
      handle,
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      anchorX,
      anchorY,
      objects: bounds.objects.map(obj => ({
        obj,
        x: obj.x,
        y: obj.y,
        width: obj.width,
        height: obj.height,
        points: obj.points ? obj.points.map(point => ({ x: point.x, y: point.y })) : null
      })),
      strokes: bounds.strokes.map(stroke => ({
        stroke,
        points: stroke.points.map(point => ({ x: point.x, y: point.y })),
        width: Number(stroke.width) || 1
      }))
    };
    return true;
  }

  _updateMultiSelectionResize(wx, wy, keepAspect = false) {
    const start = this.dragStart;
    if (start?.mode !== "multi-selection-resize") return false;

    const minSpan = Math.max(8 / this.scale, 0.01);
    let width = Math.max(minSpan, Math.abs(wx - start.anchorX));
    let height = Math.max(minSpan, Math.abs(wy - start.anchorY));
    if (keepAspect && start.bounds.width > 0 && start.bounds.height > 0) {
      const scaleX = width / start.bounds.width;
      const scaleY = height / start.bounds.height;
      if (scaleX >= scaleY) {
        height = Math.max(minSpan, start.bounds.height * scaleX);
      } else {
        width = Math.max(minSpan, start.bounds.width * scaleY);
      }
    }

    const left = start.handle.includes("w") ? start.anchorX - width : start.anchorX;
    const top = start.handle.includes("n") ? start.anchorY - height : start.anchorY;
    const scaleX = width / start.bounds.width;
    const scaleY = height / start.bounds.height;

    start.objects.forEach(entry => {
      entry.obj.x = left + (entry.x - start.bounds.x) * scaleX;
      entry.obj.y = top + (entry.y - start.bounds.y) * scaleY;
      entry.obj.width = entry.width * scaleX;
      entry.obj.height = entry.height * scaleY;
      if (entry.points && entry.obj.points) {
        entry.obj.points = entry.points.map(point => ({
          x: left + (point.x - start.bounds.x) * scaleX,
          y: top + (point.y - start.bounds.y) * scaleY
        }));
      }
    });
    start.strokes.forEach(entry => {
      entry.stroke.points = entry.points.map(point => ({
        x: left + (point.x - start.bounds.x) * scaleX,
        y: top + (point.y - start.bounds.y) * scaleY
      }));
      entry.stroke.width = Math.max(
        0.1,
        entry.width * Math.sqrt(Math.abs(scaleX * scaleY))
      );
    });
    return true;
  }

  _getSelectedItemCount() {
    return (this.multiSelectedObjects?.length || 0) +
      (this.multiSelectedStrokes?.length || 0);
  }

  _addObjectToSelection(obj) {
    if (!obj) return;
    const objects = obj.groupId
      ? this.objects.filter(candidate => candidate.groupId === obj.groupId)
      : [obj];
    const strokes = obj.groupId
      ? this.strokes.filter(candidate => candidate.groupId === obj.groupId)
      : [];

    objects.forEach(candidate => {
      if (!this.multiSelectedObjects.includes(candidate)) {
        this.multiSelectedObjects.push(candidate);
      }
    });
    strokes.forEach(candidate => {
      if (!this.multiSelectedStrokes.includes(candidate)) {
        this.multiSelectedStrokes.push(candidate);
      }
    });

    this.selectedObj = obj;
    this.selectedStroke = this.multiSelectedStrokes[0] || null;
    this.selectedTableCell = null;
    this.selectedTableRange = null;
    this._fireSelectionChange();
  }

  _retainObjectMultiSelection(obj) {
    if (!obj || !this.multiSelectedObjects.includes(obj) || this._getSelectedItemCount() <= 1) {
      return false;
    }
    this.selectedObj = obj;
    this.selectedStroke = this.multiSelectedStrokes[0] || null;
    this.selectedTableCell = null;
    this.selectedTableRange = null;
    this._fireSelectionChange();
    return true;
  }

  _retainStrokeMultiSelection(stroke) {
    if (!stroke || !this.multiSelectedStrokes.includes(stroke) || this._getSelectedItemCount() <= 1) {
      return false;
    }
    this.selectedStroke = stroke;
    this._fireSelectionChange();
    return true;
  }

  _hitTestResizeHandle(sx, sy, touch = false) {
    // Enlarge the finger target without moving the handles. Prefer the closest
    // centre when controls overlap on a small object.
    if (touch) {
      let nearest = null, distance = 22;
      for (const h of this.handleRects) {
        const d = Math.hypot(sx - h.x - h.size / 2, sy - h.y - h.size / 2);
        if (d < distance) {
          nearest = h.name;
          distance = d;
        }
      }
      return nearest;
    }
    for (const h of this.handleRects) {
      if (
        sx >= h.x &&
        sx <= h.x + h.size &&
        sy >= h.y &&
        sy <= h.y + h.size
      ) {
        return h.name;
      }
    }
    return null;
  }

  _hitTestTableControl(sx, sy) {
    for (const control of this.tableControlRects || []) {
      if (
        sx >= control.x && sx <= control.x + control.size &&
        sy >= control.y && sy <= control.y + control.size
      ) {
        return control;
      }
    }
    return null;
  }

  _activateToolForObject(obj) {
    if (!obj) return null;

    if (obj.kind === "text" || obj.kind === "link") {
      this.setTool("text");
      return "text";
    }
    if (obj.kind === "sticky") {
      this.setTool("sticky");
      return "sticky";
    }
    if (SHAPE_KINDS.has(obj.kind)) {
      this.setShapeType(obj.kind);
      this.setTool("shape");
      return "shape";
    }
    if (obj.kind === "stamp") {
      if (obj.stampKey) this.setStampType(obj.stampKey);
      this.setTool("stamp");
      return "stamp";
    }
    if (obj.kind === "table") {
      // 表の編集中は新規配置モードに入らず、選択操作を維持する。
      this.setTool("select");
      return "table";
    }
    if (obj.kind === "timer") {
      this.setTool("select");
      return "timer";
    }
    if (obj.kind === "youtube") {
      this.setTool("select");
      return "youtube";
    }
    if (obj.kind === "video" || obj.kind === "audio") {
      this.setTool("select");
      return obj.kind;
    }
    return null;
  }

  setWordCountVisible(visible) {
    const obj = this.selectedObj;
    if (obj && ["text", "sticky"].includes(obj.kind)
      && (this.tool === "select" || this.tool === obj.kind)) {
      this.setSelectedTextStyle({ showWordCount: !!visible });
    } else {
      this.textDefaults.showWordCount = !!visible;
    }
    this._updateTextCountLabel();
    this.render();
  }

  _updateTextCountLabel() {
    const label = this.textCountLabel;
    const editor = this.textEditor;
    if (!label || !editor) return;
    const visible = this.editingObj?.showWordCount && editor.style.display !== "none"
      && ["text", "sticky"].includes(this.editingObj?.kind);
    label.hidden = !visible;
    if (!visible) return;
    label.textContent = formatTextCount(editor.value);
    label.style.left = `${editor.offsetLeft + editor.offsetWidth}px`;
    label.style.top = `${editor.offsetTop + editor.offsetHeight + 2}px`;
  }

  _createTextEditor() {
    const container = this.canvas.parentElement;
    const ta = document.createElement("textarea");
    ta.style.position = "absolute";
    ta.style.display = "none";
    ta.style.resize = "none";
    ta.style.border = "1px solid #93c5fd";
    ta.style.borderRadius = "4px";
    ta.style.padding = "4px 6px";
    ta.style.background = "rgba(255,255,255,0.95)";
    ta.style.boxShadow = "0 2px 6px rgba(15,23,42,0.25)";
    ta.style.fontFamily = "system-ui, -apple-system, BlinkMacSystemFont";
    ta.style.fontSize = "14px";
    ta.style.lineHeight = "1.4";
    ta.style.outline = "none";
    ta.style.zIndex = "20";
    ta.style.whiteSpace = "pre-wrap";
    ta.style.overflow = "hidden";

    // Keep absolutely positioned board containers constrained by their insets.
    if (window.getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }
    container.appendChild(ta);
    const countLabel = document.createElement("span");
    countLabel.className = "text-editor-count";
    countLabel.hidden = true;
    container.appendChild(countLabel);
    this.textCountLabel = countLabel;

    this._listen(ta, "keydown", e => {
      // Enter during Japanese IME conversion must not commit the editor.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        this._cancelTextEditor();
      }
      if (e.key === "Tab" && this.editingTableCell) {
        e.preventDefault();
        const current = { ...this.editingTableCell };
        this._commitTextEditor();
        this._openAdjacentTableCell(current.obj, current.row, current.col, e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const wasEditingObject = !!this.editingObj;
        this._commitTextEditor();
        if (wasEditingObject) this.setTool("select");
      }
    });

    this._listen(ta, "blur", e => {
      if (this.editingObj && this.keepTextEditorOnBlur?.(e)) return;
      if (this.editingObj || this.editingTableCell) {
        this._commitTextEditor();
      }
    });

    this._listen(ta, "input", () => {
      this._updateTextCountLabel();
      if (this.editingObj) this._updateLiveTextEdit();
      if (!this.editingTableCell) return;
      const { obj, row, col } = this.editingTableCell;
      if (this._autoResizeTableRow(obj, row, { col, text: ta.value })) {
        this._positionTableCellEditor(obj, row, col);
        this.render();
      }
    });

    return ta;
  }

  _applyTextEditorLayout(obj) {
    const vertical = obj.writingMode === "vertical-rl";
    const editor = this.textEditor;
    editor.style.writingMode = vertical ? "vertical-rl" : "horizontal-tb";
    editor.style.textOrientation = "upright";
    editor.style.overflow = "auto";
    editor.style.width = `${Math.abs(obj.width) * this.scale}px`;
    editor.style.height = `${Math.abs(obj.height) * this.scale}px`;
    editor.style.fontSize = `${(obj.fontSize || 16) * this.scale}px`;
    editor.style.fontFamily = obj.fontFamily || "system-ui";
    editor.style.fontWeight = obj.bold ? "bold" : "normal";
    editor.style.color = obj.textColor || "#111827";
    editor.style.textAlign = obj.textAlign || "left";
  }

  _verticalTextColumns(obj) {
    const size = obj.fontSize || 16;
    const capacity = Math.max(1, Math.floor((Math.abs(obj.height) - 16) / size));
    this.textSegmenter ||= new Intl.Segmenter("ja", { granularity: "grapheme" });
    const columns = [];
    for (const line of (obj.text || "").split("\n")) {
      const chars = Array.from(this.textSegmenter.segment(line), part => part.segment);
      if (!chars.length) columns.push([]);
      for (let i = 0; i < chars.length; i += capacity) columns.push(chars.slice(i, i + capacity));
    }
    return columns;
  }

  _renderVerticalText(ctx, obj, x, y, width, height) {
    const size = obj.fontSize || 16;
    const columns = this._verticalTextColumns(obj);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    columns.forEach((chars, index) => {
      const cx = x + width - 8 - size * 0.7 - index * size * 1.4;
      const spare = Math.max(0, height - 16 - chars.length * size);
      const shift = obj.textAlign === "center" ? spare / 2 : obj.textAlign === "right" ? spare : 0;
      chars.forEach((ch, row) => {
        ctx.save();
        ctx.translate(cx, y + 8 + shift + (row + 0.5) * size);
        // Canvas has no writing-mode. Use upright graphemes, vertical brackets,
        // and the upper-right position of Japanese commas and full stops.
        if (/^[ー―—…‥（）()［］\[\]｛｝{}「」『』【】〈〉《》〔〕]$/.test(ch)) ctx.rotate(Math.PI / 2);
        if (/^[、。，．]$/.test(ch)) ctx.translate(size * 0.55, -size * 0.55);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      });
    });
  }

  activateTouchSelection() {
    const obj = this.selectedObj;
    if (!obj || this.tool !== "select" || this._getSelectedItemCount() !== 1) return;
    if (obj.kind === "link") {
      openHttpUrl(obj.url);
    } else if (!obj.locked && (obj.kind === "text" || obj.kind === "sticky")) {
      this.onToolChange?.("select");
      this._openTextEditorForObject(obj);
      this.render();
    }
  }

  // Resize/re-fit without replacing text, focus, selection or IME composition.
  _positionActiveEditor() {
    if (this.editingTableCell) {
      const { obj, row, col } = this.editingTableCell;
      this._positionTableCellEditor(obj, row, col);
      const cell = this._getTableCell(obj, row, col);
      this.textEditor.style.fontSize = `${(cell?.fontSize || 16) * this.scale}px`;
    } else if (this.editingObj) {
      const { x, y } = this._normalizeRect(this.editingObj);
      const point = this._worldToScreen(x, y);
      this.textEditor.style.left = `${point.x}px`;
      this.textEditor.style.top = `${point.y}px`;
      this.textEditor.style.padding = `${8 * this.scale}px`;
      this._applyTextEditorLayout(this.editingObj);
    }
  }

  _openTextEditorForObject(obj) {
    this._clearTextEditSync();
    this.editingTableCell = null;
    this.editingObj = obj;
    // Live updates share the model, but one Undo must restore the whole edit.
    this.textEditBefore = { text: obj.text || "", width: obj.width, height: obj.height };
    this.textEditor.style.boxSizing = "border-box";
    this.textEditor.style.borderRadius = "4px";
    this.textEditor.style.background = "rgba(255,255,255,0.95)";
    this.textEditor.value = obj.text || "";
    this._positionActiveEditor();
    this.textEditor.style.display = "block";

    this._updateTextCountLabel();
    this.textEditor.focus();
    this.textEditor.select();
  }

  _positionTableCellEditor(obj, row, col) {
    const { x, y, width, height } = this._normalizeRect(obj);
    const colMetric = this._getTableColumnMetrics(obj, width)[col];
    const rowMetric = this._getTableRowMetrics(obj, height)[row];
    if (!colMetric || !rowMetric) return;
    const p1 = this._worldToScreen(x + colMetric.offset, y + rowMetric.offset);
    const p2 = this._worldToScreen(
      x + colMetric.offset + colMetric.width,
      y + rowMetric.offset + rowMetric.height
    );
    this.textEditor.style.left = `${p1.x}px`;
    this.textEditor.style.top = `${p1.y}px`;
    this.textEditor.style.width = `${Math.max(44, p2.x - p1.x)}px`;
    this.textEditor.style.height = `${Math.max(36, p2.y - p1.y)}px`;
  }

  _openTableCellEditor(obj, row, col) {
    if (!obj || obj.kind !== "table" || obj.locked) return;
    this._normalizeTableObject(obj);
    const cell = this._getTableCell(obj, row, col);
    if (!cell) return;
    this.editingObj = null;
    this.editingTableCell = { obj, row, col, beforeSnapshot: this._snapshotTable(obj) };
    this._setTableCellSelection(obj, { row, col });

    this._positionTableCellEditor(obj, row, col);
    this.textEditor.style.boxSizing = "border-box";
    this.textEditor.style.writingMode = "horizontal-tb";
    this.textEditor.style.textOrientation = "mixed";
    this.textEditor.style.padding = "4px 6px";
    this.textEditor.style.borderRadius = "0";
    this.textEditor.style.background = cell.fill || "#ffffff";
    this.textEditor.style.color = cell.textColor || "#111827";
    this.textEditor.style.fontSize = `${(cell.fontSize || 16) * this.scale}px`;
    this.textEditor.style.fontFamily = cell.fontFamily || "system-ui";
    this.textEditor.style.fontWeight = cell.bold ? "bold" : "normal";
    this.textEditor.style.textAlign = cell.textAlign || "left";
    this.textEditor.value = cell.text || "";
    this.textEditor.style.display = "block";
    this._updateTextCountLabel();
    this.textEditor.focus();
    this.textEditor.select();
  }

  _openAdjacentTableCell(obj, row, col, direction) {
    if (!obj || obj.kind !== "table") return;
    const count = obj.rows * obj.cols;
    const currentIndex = row * obj.cols + col;
    const nextIndex = (currentIndex + direction + count) % count;
    this._openTableCellEditor(obj, Math.floor(nextIndex / obj.cols), nextIndex % obj.cols);
  }

  // ★ テキストボックスの高さを自動調整
  _autoResizeTextObject(obj) {
    if (!obj) return;

    if (obj.writingMode === "vertical-rl") {
      const columns = this._verticalTextColumns(obj);
      const needed = columns.length * (obj.fontSize || 16) * 1.4 + 16;
      if (Math.abs(obj.width) < needed) obj.width = Math.sign(obj.width || 1) * needed;
      return;
    }

    const fontSize = obj.fontSize || 16;
    const fontFamily = obj.fontFamily || "system-ui";
    const bold = obj.bold ? "bold " : "";
    const padding = 8;

    // 幅（左右のパディングを除いたテキスト描画可能幅）
    const baseWidth = Math.max(20, Math.abs(obj.width) - padding * 2);

    // 計測用のオフスクリーンキャンバス
    const measureCanvas = document.createElement("canvas");
    const mctx = measureCanvas.getContext("2d");
    mctx.font = `${bold}${fontSize}px ${fontFamily}`;

    const rawLines = (obj.text || "").split("\n");
    const lines = [];

    for (const raw of rawLines) {
      if (raw === "") {
        lines.push("");
        continue;
      }
      let current = "";
      for (const ch of raw) {
        const test = current + ch;
        const w = mctx.measureText(test).width;
        if (w > baseWidth && current !== "") {
          lines.push(current);
          current = ch;
        } else {
          current = test;
        }
      }
      if (current !== "" || raw === "") {
        lines.push(current);
      }
    }

    const lineHeightPx = fontSize * 1.4;
    const contentHeight = lines.length * lineHeightPx;
    const totalHeight = contentHeight + padding * 2;

    // もともと負の高さ（上向き描画）の場合もあるので符号を維持
    if (Math.abs(obj.height) < totalHeight) {
      const sign = obj.height >= 0 ? 1 : -1;
      obj.height = sign * totalHeight;
    }
  }


  _clearTextEditSync() {
    if (this.textEditSyncTimer != null) clearTimeout(this.textEditSyncTimer);
    this.textEditSyncTimer = null;
  }

  _updateLiveTextEdit() {
    const obj = this.editingObj;
    if (!obj || !this.objects.includes(obj) || obj.text === this.textEditor.value) return;
    obj.text = this.textEditor.value;
    this._autoResizeTextObject(obj);
    this._applyTextEditorLayout(obj);
    this._updateTextCountLabel();
    this._markDirty();
    this.render();
    // Throttle (not debounce): continuous typing still reaches the monitor.
    // Use the existing ordered action route; do not upload a snapshot per key.
    if (this.textEditSyncTimer != null) return;
    const pageId = this.activePageId;
    this.textEditSyncTimer = setTimeout(() => {
      this.textEditSyncTimer = null;
      if (this.editingObj !== obj || this.activePageId !== pageId || !this.objects.includes(obj)) return;
      this.onAction?.({ type: "modify", object: { ...obj }, pageId });
    }, 300);
  }

  _commitTextEditor() {
    if (this._discardEmptyNewText()) return;
    if (this.editingTableCell) {
      const { obj, row, col, beforeSnapshot } = this.editingTableCell;
      const text = this.textEditor.value;
      const before = beforeSnapshot || this._snapshotTable(obj);
      this._restoreTableSnapshot(obj, before);
      const cell = this._getTableCell(obj, row, col);
      if (cell) {
        cell.text = text;
        this._autoResizeTableRow(obj, row);
      }
      const after = this._snapshotTable(obj);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        this.history.push({ kind: "edit-table", object: obj, before, after });
        this._markDirty();
        if (this.onAction) this.onAction({ type: "modify", object: obj });
      }
      this.editingTableCell = null;
      this.textEditor.style.display = "none";
      this.render();
      return;
    }
    if (!this.editingObj) return;
    this._clearTextEditSync();
    const obj = this.editingObj;
    if (!this.objects.includes(obj)) {
      this.editingObj = null;
      this.textEditBefore = null;
      this.textEditor.style.display = "none";
      return;
    }

    // ★ 変更前の状態を保存
    const before = this.textEditBefore || {
      text: obj.text || "",
      width: obj.width,
      height: obj.height
    };

    // テキストを反映
    obj.text = this.textEditor.value;

    // ★ 内容に応じて高さを自動調整
    this._autoResizeTextObject(obj);

    // ★ 変更後の状態
    const after = {
      text: obj.text || "",
      width: obj.width,
      height: obj.height
    };

    // ★ テキストやサイズに変更があれば履歴に積む
    if (
      before.text !== after.text ||
      before.width !== after.width ||
      before.height !== after.height
    ) {
      if (!this.history) this.history = [];
      this.history.push({
        kind: "edit-text",
        object: obj,
        before,
        after
      });

      // ★ 追加：変更フラグを立てる
      this._markDirty();
    }

    if (this.onAction) {
      this.onAction({ type: "modify", object: obj });
    }
    this.editingObj = null;
    this.textEditBefore = null;
    this.newTextObject = null;
    this.textEditor.style.display = "none";
    this.render();
  }



  _cancelTextEditor() {
    if (this.newTextObject === this.editingObj && this.editingObj) {
      this.textEditor.value = "";
      if (this._discardEmptyNewText()) return;
    }
    this._clearTextEditSync();
    if (this.editingObj && this.textEditBefore && this.objects.includes(this.editingObj)) {
      const obj = this.editingObj;
      const changed = obj.text !== this.textEditBefore.text ||
        obj.width !== this.textEditBefore.width || obj.height !== this.textEditBefore.height;
      Object.assign(obj, this.textEditBefore);
      if (changed) this._markDirty();
      // The last sent preview can differ even when typing restored the local
      // original before Escape, so always flush the restored state.
      this.onAction?.({ type: "modify", object: { ...obj } });
    }
    this.textEditBefore = null;
    if (this.editingTableCell?.beforeSnapshot) {
      this._restoreTableSnapshot(
        this.editingTableCell.obj,
        this.editingTableCell.beforeSnapshot
      );
    }
    this.editingObj = null;
    this.editingTableCell = null;
    this.textEditor.style.display = "none";
    this.render();
  }

  _normalizeRect(obj) {
    let { x, y, width, height } = obj;
    if (width < 0) {
      x = x + width;
      width = -width;
    }
    if (height < 0) {
      y = y + height;
      height = -height;
    }
    return { x, y, width, height };
  }

  _discardEmptyNewText() {
    const obj = this.editingObj;
    if (!obj || obj.kind !== "text" || this.newTextObject !== obj || this.textEditor.value.trim()) return false;
    this._clearTextEditSync();
    this.objects = this.objects.filter(item => item !== obj);
    this.history = this.history.filter(entry => entry.id !== obj.id && entry.object !== obj);
    this.redoHistory = (this.redoHistory || []).filter(entry => entry.id !== obj.id && entry.object !== obj);
    this.editingObj = null;
    this.textEditBefore = null;
    this.newTextObject = null;
    this.textEditor.style.display = "none";
    if (this.selectedObj === obj) this._setSelected(null);
    this._markDirty();
    this.onAction?.({ type: "delete", objectId: obj.id });
    this.render();
    return true;
  }

  _updateTextPlacement(wx, wy) {
    const p = this.textPlacement;
    p.endX = wx;
    p.endY = wy;
    if (Math.hypot(wx - p.x, wy - p.y) * this.scale >= 6) p.dragged = true;
  }

  _createTextObject(wx, wy, kind, bounds = null) {
    const id = this._newEntityId("object");
    const width = bounds?.width ?? 240;
    const height = bounds?.height ?? (kind === "sticky" ? 240 : 60);

    // ★ デフォルトスタイルを使用
    const d = this.textDefaults || {};
    const fontSize = d.fontSize || 16;
    const fontFamily = d.fontFamily || "system-ui";
    const bold = !!d.bold;
    const textColor = d.color || "#111827";
    const textAlign = d.align || "left";

    const obj = {
      id,
      kind, // "text" または "sticky"
      // クリック位置を左上にするならそのまま、中央にしたければ wx - width/2 などにしてOK
      x: wx,
      y: wy,
      width,
      height,
      text: "",
      fontSize,
      fontFamily,
      bold,
      textColor,
      textAlign,
      showWordCount: !!d.showWordCount,
      writingMode: d.writingMode || "horizontal-tb",
      ...(kind === "text" ? {
        borderVisible: !!d.borderVisible,
        borderColor: d.borderColor || "#111827",
        borderWidth: d.borderWidth || 2,
        borderStyle: d.borderStyle || "solid"
      } : {}),
      fill: kind === "sticky" ? this.stickyColor : "transparent",
      stroke: kind === "sticky" ? this.stickyColor : this.penColor,
      strokeWidth: 2
    };

    // ★ 実際に追加して選択＆編集開始
    this._addObject(obj);
    // Receivers must know this ID before the first text modification arrives.
    this.onAction?.({ type: "object", object: { ...obj } });
    this.render();
    this._openTextEditorForObject(obj);

    this.newTextObject = kind === "text" ? obj : null;

    //   テキスト／付箋を配置して編集状態になったら
    //   ツールを自動で「選択」に戻す
    this.tool = "select";
    this.onToolChange?.("select");
  }




  _startShape(wx, wy, kind, preview = false) {
    if (kind === "auto") {
      this.autoShapePoints = [{ x: wx, y: wy }];
      this.isDrawingShape = true;
      this._setSelected(null);
      return;
    }
    const id = this._newEntityId("object");
    const defaults = this.shapeDefaults || {};
    const obj = {
      id,
      kind,
      x: wx,
      y: wy,
      width: 0,
      height: 0,
      stroke: defaults.stroke || "#111827",
      strokeWidth: defaults.strokeWidth || 3,
      fill: FILLABLE_SHAPE_KINDS.has(kind) ? (defaults.fill || "transparent") : "transparent"
    };

    if (kind === "triangle") {
      obj.points = [
        { x: wx, y: wy },
        { x: wx, y: wy },
        { x: wx, y: wy }
      ];
    }

    if (kind === "parabola" || kind === "sine") {
      obj.curveAxis = "x";
      obj.curve = kind === "parabola"
        ? { a: 4, b: -4, c: 1 }
        : { amplitude: 0.5, frequency: Math.PI * 4, phase: 0, offset: 0.5 };
    }

    if (kind === "tri-prism" || kind === "rect-prism") {
      obj.depth = 24;
    } else if (kind === "cylinder") {
      obj.depth = defaults.depthRatio || 0.24;
    }

    this.shapeStartX = wx;
    this.shapeStartY = wy;
    this.shapeDraft = obj;
    this.isDrawingShape = true;
    if (preview) this.touchShape = obj;
    else this._addObject(obj);
  }

  _updateShape(wx, wy, isShiftKey = false) {
    if (this.autoShapePoints) {
      const last = this.autoShapePoints.at(-1);
      if (Math.hypot(wx - last.x, wy - last.y) >= 1 / this.scale) {
        this.autoShapePoints.push({ x: wx, y: wy });
      }
      this.render();
      return;
    }
    if (!this.shapeDraft) return;
    const kind = this.shapeDraft.kind;

    let w = wx - this.shapeStartX;
    let h = wy - this.shapeStartY;

    if (isShiftKey && FILLABLE_SHAPE_KINDS.has(kind) && !["tri-prism", "rect-prism", "cylinder"].includes(kind)) {
      const size = Math.max(Math.abs(w), Math.abs(h)) || 1;
      w = w < 0 ? -size : size;
      h = h < 0 ? -size : size;
    }

    this.shapeDraft.width = w;
    this.shapeDraft.height = h;

    if (kind === "tri-prism" || kind === "rect-prism") {
      const ratio = this.shapeDefaults?.depthRatio || 0.24;
      this.shapeDraft.depth = Math.max(12, Math.min(80, Math.min(Math.abs(w), Math.abs(h)) * ratio));
    }

    if (kind === "triangle" && this.shapeDraft.points) {
      const { x, y, width, height } = this._normalizeRect(this.shapeDraft);
      const v0 = { x: x + width / 2, y };
      const v1 = { x, y: y + height };
      const v2 = { x: x + width, y: y + height };
      this.shapeDraft.points[0] = v0;
      this.shapeDraft.points[1] = v1;
      this.shapeDraft.points[2] = v2;
    }

    this.render();
  }

  _finishShape() {
    if (this.autoShapePoints) {
      const points = this.autoShapePoints;
      this.autoShapePoints = null;
      this.isDrawingShape = false;
      const length = points.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0);
      if (length >= 8 / this.scale) {
        const geometry = recognizeShape(points);
        if (geometry) {
          const obj = { id: this._newEntityId("object"), ...geometry,
            stroke: this.shapeDefaults?.stroke || "#111827", strokeWidth: this.shapeDefaults?.strokeWidth || 3,
            fill: FILLABLE_SHAPE_KINDS.has(geometry.kind) ? this.shapeDefaults?.fill || "transparent" : "transparent" };
          this._addObject(obj);
          this.onAction?.({ type: "object", object: obj });
        } else {
          // Ambiguous scribbles stay editable ink instead of being forced into a wrong shape.
          const stroke = { id: this._newEntityId("stroke"), type: "pen", points,
            color: this.shapeDefaults?.stroke || "#111827", width: this.shapeDefaults?.strokeWidth || 3 };
          this._addStroke(stroke);
          this.onAction?.({ type: "stroke", stroke });
        }
        this._markDirty();
      }
      this.setTool("select");
      this.render();
      return;
    }
    if (!this.shapeDraft) return;
    const preview = this.touchShape;
    this.touchShape = null;
    if (this.shapeDraft.curve) Object.assign(this.shapeDraft, this._normalizeRect(this.shapeDraft));
    const { width, height } = this.shapeDraft;
    if (Math.abs(width) < 2 && Math.abs(height) < 2) {
      this.objects = this.objects.filter(o => o.id !== this.shapeDraft.id);
      this.history = this.history.filter(
        h => !(h.kind === "object" && h.id === this.shapeDraft.id)
      );
      this._setSelected(null);
    } else {
      if (preview) this._addObject(this.shapeDraft);
      if (this.onAction) {
        this.onAction({ type: "object", object: this.shapeDraft });
      }
      // ★ 追加：図形が確定したので未保存フラグを立てる
      if (!preview) this._markDirty();
    }
    this.isDrawingShape = false;
    this.shapeDraft = null;

    // ★ 図形を置いたら自動的に選択ツールへ戻す
    this.setTool("select");
    this.render();
  }

  _shapeEditSnapshot(obj) {
    return Object.fromEntries(["x", "y", "width", "height", "curve", "curveAxis", "arcStart", "arcSweep", "shapeVertices"]
      .map(key => [key, obj[key] == null ? null : JSON.parse(JSON.stringify(obj[key]))]));
  }

  _shapeEditControls(obj) {
    const { x, y, width, height } = this._normalizeRect(obj);
    const controls = [];
    if (obj.curve) {
      controls.push({ name: "shape-start", ...curvePoint(obj, 0) }, { name: "shape-end", ...curvePoint(obj, 1) });
      if (obj.kind === "sine") controls.push({ name: "shape-period", x: x + width / 2, y: y + height + 28 / this.scale });
    }
    if (obj.kind === "ellipse") {
      const start = obj.arcStart || 0, sweep = obj.arcSweep ?? Math.PI * 2;
      for (const [name, angle, extra] of [["shape-arc-start", start, 0], ["shape-arc-end", start + sweep, 18 / this.scale]]) {
        controls.push({ name, x: x + width / 2 + (width / 2 + extra) * Math.cos(angle),
          y: y + height / 2 + (height / 2 + extra) * Math.sin(angle) });
      }
    }
    // Vertex handles preserve the recognized orientation; corner handles scale the whole figure.
    if (obj.shapeVertices && obj.kind === "triangle") obj.shapeVertices.forEach((p, i) => controls.push({ name: `shape-vertex-${i}`, x: x + width * p.x, y: y + height * p.y }));
    const angle = obj.rotation || 0, cx = x + width / 2, cy = y + height / 2;
    return controls.map(p => ({ ...p, x: cx + (p.x-cx)*Math.cos(angle)-(p.y-cy)*Math.sin(angle), y: cy+(p.x-cx)*Math.sin(angle)+(p.y-cy)*Math.cos(angle) }));
  }

  _updateShapeControl(obj, wx, wy, stretch = false) {
    const before = this.dragStart.shapeBefore;
    Object.assign(obj, JSON.parse(JSON.stringify(before)));
    const angle = obj.rotation || 0, cx = obj.x + obj.width / 2, cy = obj.y + obj.height / 2;
    const px = cx + (wx-cx)*Math.cos(angle)+(wy-cy)*Math.sin(angle);
    const py = cy - (wx-cx)*Math.sin(angle)+(wy-cy)*Math.cos(angle);
    const handle = this.resizeHandle;
    if (handle === "shape-start" || handle === "shape-end") {
      const t = obj.curveAxis === "y" ? (py-obj.y)/(obj.height || 1) : (px-obj.x)/(obj.width || 1);
      const start = handle === "shape-start" ? Math.min(.97, t) : 0, end = handle === "shape-end" ? Math.max(.03, t) : 1;
      if (stretch && obj.kind === "sine") {
        if (obj.curveAxis === "y") { obj.y += obj.height*start; obj.height *= end-start; }
        else { obj.x += obj.width*start; obj.width *= end-start; }
      } else setCurveRange(obj, start, end);
    } else if (handle === "shape-period") {
      const delta = (px-this.dragStart.localX) / Math.max(10, obj.width);
      obj.curve = { ...obj.curve, frequency: Math.max(Math.PI*.4, Math.min(Math.PI*40, obj.curve.frequency*Math.exp(delta*2))) };
      setCurveRange(obj, 0, 1);
    } else if (handle.startsWith("shape-arc-")) {
      const a = Math.atan2((py-cy)/(obj.height/2 || 1), (px-cx)/(obj.width/2 || 1));
      const tau = Math.PI*2, start = obj.arcStart || 0, end = start + (obj.arcSweep ?? tau);
      const sweep = ((handle === "shape-arc-start" ? end-a : a-start) % tau + tau) % tau;
      obj.arcStart = handle === "shape-arc-start" ? a : start;
      obj.arcSweep = sweep < .045 || tau-sweep < .045 ? tau : sweep;
    } else if (handle.startsWith("shape-vertex-")) {
      const index = Number(handle.split("-").at(-1));
      obj.shapeVertices[index] = { x: (px-obj.x)/(obj.width || 1), y: (py-obj.y)/(obj.height || 1) };
      const vertices = obj.shapeVertices.map(p => ({ x:obj.x+p.x*obj.width, y:obj.y+p.y*obj.height }));
      obj.x = Math.min(...vertices.map(p=>p.x)); obj.y = Math.min(...vertices.map(p=>p.y));
      obj.width = Math.max(1, Math.max(...vertices.map(p=>p.x))-obj.x); obj.height = Math.max(1,Math.max(...vertices.map(p=>p.y))-obj.y);
      obj.shapeVertices = vertices.map(p=>({ x:(p.x-obj.x)/obj.width,y:(p.y-obj.y)/obj.height }));
    }
    // A changed local bounding box must not shift an already rotated curve/polygon.
    const dx = obj.x + obj.width/2-cx, dy = obj.y+obj.height/2-cy;
    obj.x += dx*Math.cos(angle)-dy*Math.sin(angle)-dx;
    obj.y += dx*Math.sin(angle)+dy*Math.cos(angle)-dy;
    this.render();
  }

  _placeStampAt(wx, wy) {
    const key = this.currentStampType || "star-yellow";
    const preset = this.stampPresets[key] || this.stampPresets["star-yellow"];
    const size = preset.baseSize || 80;
    const half = size / 2;

    const id = this._newEntityId("object");
    const obj = {
      id,
      kind: "stamp",
      stampKey: key,
      x: wx - half,
      y: wy - half,
      width: size,
      height: size,
      locked: false
    };

    this._addObject(obj);
    recordStampUse(key);
    if (this.onAction) {
      this.onAction({ type: "object", object: obj });
    }
    this.render();
  }

  _attachEvents() {
    const canvas = this.canvas;
    let pendingTouch = null;
    let selectionTouch = null;
    let lastTap = null;
    let stylusId = null;
    let ignoreRemaining = false;

    const getPos = e => {
      const rect = canvas.getBoundingClientRect();
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const world = this._screenToWorld(sx, sy);
      return { sx, sy, wx: world.x, wy: world.y };
    };

    const readPinch = touches => {
      const a = touches[0], b = touches[1];
      const rect = canvas.getBoundingClientRect();
      return {
        sx: (a.clientX + b.clientX) / 2 - rect.left,
        sy: (a.clientY + b.clientY) / 2 - rect.top,
        distance: Math.max(24, Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY))
      };
    };

    const startPinch = touches => {
      const { sx, sy, distance } = readPinch(touches);
      this.pinch = { distance, scale: this.scale, anchor: this._screenToWorld(sx, sy) };
    };

    const finishStroke = () => {
      this.isDrawingStroke = false;
      if (this.touchStroke) {
        const stroke = this.touchStroke;
        this.touchStroke = null;
        // A dot is a round stroke with coincident endpoints. Leave single
        // mouse clicks and pre-existing one-point records unchanged.
        if (stroke.points.length === 1) stroke.points.push({ ...stroke.points[0] });
        this._addStroke(stroke);
        this.render();
      }
      if (this.currentStroke) this.onAction?.({ type: "stroke", stroke: this.currentStroke });
      this.currentStroke = null;
    };

    // Roll back only the current gesture, without consuming the previous Undo
    // or sending provisional edits to the other side of a correction session.
    const cancelTouch = () => {
      const start = this.dragStart;
      if (start && (this.isDraggingObj || this.isResizingObj)) {
        for (const { obj, x, y, width, height, points } of start.objects || []) {
          Object.assign(obj, { x, y, width, height });
          if (points) obj.points = points;
        }
        for (const { stroke, points, width } of start.strokes || []) {
          Object.assign(stroke, { points, width });
        }
        if (start.touchBefore) Object.assign(start.touchTarget, start.touchBefore);
      }
      const cells = this.tableCellResizeStart;
      if (cells) this._restoreTableSnapshot(cells.obj, cells.beforeSnapshot);
      pendingTouch = selectionTouch = lastTap = null;
      this.laserTrail?.end();
      this.pinch = this.textPlacement = this.tableCellResizeStart = null;
      this.pendingTableTouchTap = this.lastTableTap = null;
      this.currentStroke = this.touchStroke = this.touchErasures = this.lastEraserPoint = null;
      this.shapeDraft = this.touchShape = this.autoShapePoints = null;
      this.dragStart = this.resizeHandle = this.tableCellSelectionObject = null;
      this.selectionBoxStart = this.selectionBoxEnd = null;
      this.isDrawingStroke = this.isDrawingShape = this.isPanning = false;
      this.isErasingTeacher = this.isErasingStroke = false;
      this.isResizingTableCells = this.isSelectingTableCells = false;
      this.isDraggingObj = this.isResizingObj = this.isBoxSelecting = false;
      canvas.style.cursor = "";
      this.render();
    };

    const down = e => {
      e.preventDefault();
      this.touchInput = !!e.touches;
      if (!this.touchInput) lastTap = null;

      const wasEditingObject = !!this.editingObj;
      if (this.editingObj || this.editingTableCell) {
        this._commitTextEditor();
      }
      // Existing text and sticky-note objects temporarily activate their
      // matching creation tool while their editor is open.  The click that
      // closes that editor must behave as selection, not place a new object.
      if (wasEditingObject) {
        this.setTool("select");
      }

      if (e.touches && e.touches.length >= 2) {
        cancelTouch();
        startPinch(e.touches);
        return;
      }

      const { sx, sy, wx, wy } = getPos(e);
      const button = e.button != null ? e.button : 0;

      if (button === 1 || button === 2 || e.altKey) {
        this.isPanning = true;
        this.lastPanScreenX = sx;
        this.lastPanScreenY = sy;
        canvas.style.cursor = "grabbing";
        return;
      }

      if (this.tool === "laser" && button === 0) {
        this.laserTrail.begin(wx, wy);
        return;
      }

      const insideMultiSelection = this.tool === "select" && !e.shiftKey &&
        this._isInsideMultiSelectionBounds(wx, wy);
      if (button === 0 && !insideMultiSelection) {
        const tableControl = this.tool === "select" ? this._hitTestTableControl(sx, sy) : null;
        if (tableControl?.object?.kind === "table") {
          this._setSelected(tableControl.object);
          if (tableControl.action === "add-column") this._addTableColumn(tableControl.object);
          if (tableControl.action === "add-row") this._addTableRow(tableControl.object);
          return;
        }
        const timerControl = this._findTimerControlAt(wx, wy);
        if (timerControl && this._handleTimerControl(timerControl.obj, timerControl.control)) {
          this._setSelected(timerControl.obj);
          return;
        }
      }

      if (this.tool === "pen" || this.tool === "highlighter" || this.tool === "eraser") {
        if (e.touches && this.tool === "eraser") {
          this.touchErasures = { strokes: new Set(), objects: new Set() };
        }
        // ★ 教員モードの消しゴム：既存通り「教員注釈だけ削除」
        if (this.tool === "eraser" && this.isTeacherMode) {
          this.isErasingTeacher = true;
          this.lastEraserPoint = { x: wx, y: wy };
          if (this._eraseStrokesAlongPath(this.lastEraserPoint, this.lastEraserPoint, true)) {
            this.render();
          }
          return;
        }

        // ★ 一般用の消しゴム：ストロークを「まるごと削除」するモードにする
        if (this.tool === "eraser") {
          this.isErasingStroke = true;
          this.lastEraserPoint = { x: wx, y: wy };
          if (this._eraseStrokesAlongPath(this.lastEraserPoint, this.lastEraserPoint)) {
            this.render();
          }
          return;
        }

        // ★ ここから先はペン／蛍光ペンだけ
        this.isDrawingStroke = true;
        let color = this.penColor;
        let width = this.penWidth;
        let type = this.tool;
        if (type === "highlighter") {
          color = this.highlighterColor;
          width = this.highlighterWidth;
        }
        this.currentStroke = {
          type,
          color,
          width,
          points: [{ x: wx, y: wy }],
          isTeacherAnnotation: !!this.isTeacherMode
        };
        if (e.touches) this.touchStroke = this.currentStroke;
        else this._addStroke(this.currentStroke);
        this.render();
        return;
      }


      if (this.tool === "text") {
        this.textPlacement = { x: wx, y: wy, endX: wx, endY: wy, dragged: false };
        return;
      }
      if (this.tool === "sticky") {
        this._createTextObject(wx, wy, "sticky");
        return;
      }

      if (this.tool === "shape") {
        const kind = this.currentShapeType || "auto";
        this._startShape(wx, wy, kind, !!e.touches);
        return;
      }

      if (this.tool === "stamp") {
        this._placeStampAt(wx, wy);
        return;
      }

      if (this.tool === "table") {
        this._placeTableAt(wx, wy);
        return;
      }

      if (this.tool === "timer") {
        this._placeTimerAt(wx, wy);
        return;
      }

      if (this.tool === "select") {
        const selectedTable =
          this.multiSelectedObjects.length === 1 && this.selectedObj?.kind === "table"
            ? this.selectedObj
            : null;
        const handle = this._hitTestResizeHandle(sx, sy, !!e.touches);
        const selectedTableHandle = selectedTable && handle;
        const tableResizeHit = selectedTable && !selectedTableHandle
          ? this._hitTestTableCellResize(selectedTable, wx, wy)
          : null;
        if (tableResizeHit && this._startTableCellResize(selectedTable, tableResizeHit, wx, wy)) {
          canvas.style.cursor = tableResizeHit.axis === "column" ? "col-resize" : "row-resize";
          return;
        }

        if (this._getSelectedItemCount() > 1) {
          if (handle && this._startMultiSelectionResize(handle)) {
            this.isResizingObj = true;
            this.resizeHandle = handle;
            return;
          }
          if (insideMultiSelection) {
            this._startSelectionDrag(wx, wy);
            this.render();
            return;
          }
        }

        const selectedStroke = this._getSingleSelectedStroke();
        if (selectedStroke && !selectedStroke.locked) {
          if (handle) {
            this.isResizingObj = true;
            this.resizeHandle = handle;
            if (this._startStrokeTransform(selectedStroke, handle, wx, wy)) {
              return;
            }
            this.isResizingObj = false;
            this.resizeHandle = null;
          }

          // Once a stroke is selected, its visible selection rectangle is its
          // drag target, not just the few pixels occupied by the ink itself.
          if (this._isInsideSelectedStrokeBounds(wx, wy)) {
            this._startSelectionDrag(wx, wy);
            this.render();
            return;
          }
        }

        if (this.multiSelectedObjects.length === 1 && this.selectedObj) {
          if (handle) {
            this.isResizingObj = true;
            this.resizeHandle = handle;

            const obj = this.selectedObj;

            if (handle.startsWith("shape-")) {
              const cx = obj.x + obj.width / 2, cy = obj.y + obj.height / 2, angle = obj.rotation || 0;
              this.dragStart = { shapeBefore: this._shapeEditSnapshot(obj), localX: cx+(wx-cx)*Math.cos(angle)+(wy-cy)*Math.sin(angle) };
              return;
            }

            // ★ ① 回転ハンドルを掴んだとき
            if (handle === "rotate") {
              const { x, y, width, height } = this._normalizeRect(obj);
              const cx = x + width / 2;
              const cy = y + height / 2;

              this.dragStart = {
                mode: "rotate",
                cx,
                cy,
                startAngle: obj.rotation || 0,
                startPointerAngle: Math.atan2(wy - cy, wx - cx)
              };
              return;
            }

            // ★ ② 直線 / 矢印 / 相互矢印のリサイズ開始
            if (obj.kind === "line" || obj.kind === "arrow" || obj.kind === "double-arrow") {
              this.dragStart = {
                wx,
                wy,
                handle,
                objects: [
                  {
                    obj,
                    x: obj.x,
                    y: obj.y,
                    width: obj.width,
                    height: obj.height,
                    // リサイズ前の端点（ワールド座標）
                    x1: obj.x,
                    y1: obj.y,
                    x2: obj.x + obj.width,
                    y2: obj.y + obj.height
                  }
                ],
                strokes: []
              };
              return;
            }

            // ★ ③ 3D 図形の depth ハンドル
            // ★ 3D 図形の depth ハンドル
            if (
              (obj.kind === "tri-prism" || obj.kind === "rect-prism" || obj.kind === "cylinder") &&
              handle === "depth"
            ) {
              const { x, y, width, height } = this._normalizeRect(obj);

              if (obj.kind === "cylinder") {
                // 円柱：depth は「つぶれ具合の割合」として扱う
                const cx = x + width / 2;
                const cy = y + height / 2;
                const baseRy = Math.abs(width) / 2; // 横半径を基準にする

                const ratio0 =
                  typeof obj.depth === "number" && obj.depth > 0
                    ? obj.depth
                    : 0.25; // 初期値

                this.dragStart = {
                  mode: "depth",
                  kind: "cylinder",
                  cx,
                  cy,
                  baseRy,
                  ratio0
                };
              } else {
                // tri-prism / rect-prism：従来通り「奥行き距離」として扱う
                const depth = obj.depth != null ? obj.depth : 40;
                const frontTopRight = { x: x + width, y: y };

                this.dragStart = {
                  mode: "depth",
                  kind: "prism",
                  wx,
                  wy,
                  frontX: frontTopRight.x,
                  frontY: frontTopRight.y,
                  depth0: depth
                };
              }
              return;
            }


            // ★ ④ それ以外（矩形・円・付箋など）：従来通りのリサイズ
            const { x, y, width, height } = this._normalizeRect(obj);
            const aspect = width !== 0 ? Math.abs(height / width) : null;

            let anchorX = x;
            let anchorY = y;
            if (handle === "se") {
              anchorX = x;
              anchorY = y;
            } else if (handle === "ne") {
              anchorX = x;
              anchorY = y + height;
            } else if (handle === "sw") {
              anchorX = x + width;
              anchorY = y;
            } else if (handle === "nw") {
              anchorX = x + width;
              anchorY = y + height;
            }

            this.dragStart = {
              wx,
              wy,
              x,
              y,
              width,
              height,
              anchorX,
              anchorY,
              aspect
            };
            return;
          }
        }



        const hitObj = this._hitTestObject(wx, wy);
        if (hitObj) {
          if (
            !e.shiftKey &&
            hitObj.kind === "youtube" &&
            this._isYouTubePlayButtonHit(hitObj, wx, wy)
          ) {
            this._setSelected(hitObj);
            this.render();
            this.activateYouTubePlayer(hitObj);
            e.preventDefault?.();
            return;
          }
          if (
            !e.shiftKey &&
            (hitObj.kind === "video" || hitObj.kind === "audio") &&
            this._isVideoPlayButtonHit(hitObj, wx, wy)
          ) {
            this._setSelected(hitObj);
            this.render();
            this.activateVideoPlayer(hitObj);
            e.preventDefault?.();
            return;
          }
          if (hitObj.kind === "table") {
            const cell = this._getTableCellAt(hitObj, wx, wy) || { row: 0, col: 0 };
            const wasTableSelected =
              this.selectedObj === hitObj &&
              this.multiSelectedObjects.length === 1 &&
              this.multiSelectedObjects[0] === hitObj;
            const retainedMultiSelection = !wasTableSelected &&
              this._retainObjectMultiSelection(hitObj);
            if (e.shiftKey && !wasTableSelected && !retainedMultiSelection) {
              this._addObjectToSelection(hitObj);
              this._startSelectionDrag(wx, wy);
              this.render();
              return;
            }
            if (retainedMultiSelection) {
              this._startSelectionDrag(wx, wy);
              this.render();
              return;
            }
            if (e.touches) {
              const now = Date.now();
              this.pendingTableTouchTap = {
                object: hitObj,
                objectId: hitObj.id,
                ...cell,
                startWx: wx,
                startWy: wy,
                moved: false,
                isDoubleTap:
                  this.lastTableTap?.objectId === hitObj.id &&
                  this.lastTableTap?.row === cell.row &&
                  this.lastTableTap?.col === cell.col &&
                  now - this.lastTableTap.time < 500
              };
            } else {
              this.pendingTableTouchTap = null;
              this.lastTableTap = null;
            }
            const currentRange = wasTableSelected
              ? this.getSelectedTableCellRange()
              : null;
            const anchor = e.shiftKey && currentRange
              ? { row: currentRange.anchorRow, col: currentRange.anchorCol }
              : cell;
            this._setTableCellSelection(hitObj, anchor, cell);

            // 未選択の表は全体を移動し、選択済みの表はセル範囲を選択する。
            if (wasTableSelected) {
              this.isSelectingTableCells = true;
              this.tableCellSelectionObject = hitObj;
              e.preventDefault?.();
            } else {
              this._startSelectionDrag(wx, wy);
            }
            this.render();
            return;
          }
          this.lastTableTap = null;
          if (e.shiftKey) {
            this._addObjectToSelection(hitObj);
          } else if (this._retainObjectMultiSelection(hitObj)) {
            // Keep the whole selection so dragging any selected item moves all of it.
          } else {
            if (hitObj.groupId) {
              const gid = hitObj.groupId;
              this.multiSelectedObjects = this.objects.filter(o => o.groupId === gid);
              this.multiSelectedStrokes = this.strokes.filter(s => s.groupId === gid);
              const textObj =
                this.multiSelectedObjects.find(
                  o => o.kind === "text" || o.kind === "link"
                ) || null;
              this.selectedObj = textObj || this.multiSelectedObjects[0] || null;
              this.selectedStroke = this.multiSelectedStrokes[0] || null;
              this._fireSelectionChange();
            } else {
              this._setSelected(hitObj);
            }
          }

          this._startSelectionDrag(wx, wy);
          this.render();
          return;
        }

        const hitStroke = this._hitTestStroke(wx, wy);
        if (hitStroke) {
          if (e.shiftKey) {
            this._setSelectedStroke(hitStroke, true);
          } else if (this._retainStrokeMultiSelection(hitStroke)) {
            // Keep the whole selection so dragging any selected stroke moves all of it.
          } else {
            if (hitStroke.groupId) {
              const gid = hitStroke.groupId;
              this.multiSelectedObjects = this.objects.filter(o => o.groupId === gid);
              this.multiSelectedStrokes = this.strokes.filter(s => s.groupId === gid);
              const textObj =
                this.multiSelectedObjects.find(
                  o => o.kind === "text" || o.kind === "link"
                ) || null;
              this.selectedObj = textObj || this.multiSelectedObjects[0] || null;
              this.selectedStroke = this.multiSelectedStrokes[0] || null;
              this._fireSelectionChange();
            } else {
              this._setSelectedStroke(hitStroke, false);
            }
          }

          this._startSelectionDrag(wx, wy);
          this.render();
          return;
        }

        this.isBoxSelecting = true;
        this.selectionBoxStart = { x: wx, y: wy };
        this.selectionBoxEnd = { x: wx, y: wy };
        this.selectedObj = null;
        this.multiSelectedObjects = [];
        this.selectedStroke = null;
        this.multiSelectedStrokes = [];
        this.selectedTableCell = null;
        this.selectedTableRange = null;
        this._fireSelectionChange();
        this.render();
        return;
      }
    };

    // 先に触れた指だけで線や消去履歴を作らない。ペン入力はそのまま開始する。
    const touchStart = e => {
      const selecting = this.tool === "select" && e.touches.length === 1;
      if (e.touches.length === 1 && e.touches[0].touchType !== "stylus" &&
          this.tool !== "select" && this.tool !== "laser") {
        e.preventDefault();
        lastTap = null;
        pendingTouch = e;
        return;
      }
      down(e);
      if (selecting) {
        const point = e.touches[0];
        selectionTouch = {
          x: point.clientX, y: point.clientY, time: Date.now(), moved: false,
          object: this._getSelectedItemCount() === 1 ? this.selectedObj : null
        };
        // Multi-selection and stroke drags already retain their initial geometry.
        const start = this.dragStart;
        if (this.isResizingObj && start && !start.objects && !start.strokes && this.selectedObj) {
          const obj = this.selectedObj;
          start.touchTarget = obj;
          start.touchBefore = {
            ...this._shapeEditSnapshot(obj), rotation: obj.rotation, depth: obj.depth,
            ...(obj.points ? { points: obj.points.map(p => ({ ...p })) } : {})
          };
        }
      }
    };

    const move = e => {
      if (this.pinch) {
        if (!e.touches || e.touches.length < 2) return;
        e.preventDefault();
        const { sx, sy, distance } = readPinch(e.touches);
        const start = this.pinch;
        // 平行移動中の指の揺れは倍率に反映せず、しきい値を越えた分だけ拡縮する。
        const delta = distance - start.distance;
        const slop = Math.min(4, start.distance * 0.03);
        const adjusted = distance - Math.sign(delta) * Math.min(slop, Math.abs(delta));
        const scale = start.scale * (adjusted / start.distance) ** PINCH_SENSITIVITY;
        this._zoomAtScreenPoint(sx, sy, scale, start.anchor);
        if (this.scale !== scale) startPinch(e.touches);
        return;
      }

      if (this.isPanning) {
        e.preventDefault();
        const { sx, sy } = getPos(e);
        this._panBy(sx - this.lastPanScreenX, sy - this.lastPanScreenY);
        this.lastPanScreenX = sx;
        this.lastPanScreenY = sy;
        return;
      }

      if (pendingTouch && e.touches?.length === 1) {
        e.preventDefault();
        if (["stamp", "sticky", "timer", "table"].includes(this.tool)) return;
        const first = pendingTouch.touches[0], point = e.touches[0];
        if (Math.hypot(point.clientX - first.clientX, point.clientY - first.clientY) < 4) return;
        down(pendingTouch);
        pendingTouch = null;
      }

      if (selectionTouch && e.touches?.length === 1 && !selectionTouch.moved) {
        const point = e.touches[0];
        const distance = Math.hypot(point.clientX - selectionTouch.x, point.clientY - selectionTouch.y);
        if (distance < (point.touchType === "stylus" ? 2 : 8)) return;
        selectionTouch.moved = true;
        lastTap = null;
      }

      if (!e.touches) {
        const { sx, sy, wx, wy } = getPos(e);
        const selectedTable =
          this.tool === "select" &&
          this.multiSelectedObjects.length === 1 &&
          this.selectedObj?.kind === "table"
            ? this.selectedObj
            : null;
        const tableControlHovered = this.tool === "select"
          ? this._hitTestTableControl(sx, sy)
          : null;
        const resizeHandleHovered = this.tool === "select"
          ? this._hitTestResizeHandle(sx, sy)
          : null;
        const tableResizeHit = selectedTable && !tableControlHovered && !resizeHandleHovered
          ? this._hitTestTableCellResize(selectedTable, wx, wy)
          : null;
        const isHandleHovered =
          this.tool === "select" && (
            !!resizeHandleHovered ||
            !!tableControlHovered
          );
        if (tableResizeHit) {
          canvas.style.cursor = tableResizeHit.axis === "column" ? "col-resize" : "row-resize";
        } else {
          const canDragSelection = this.tool === "select" && !e.shiftKey &&
            this._isInsideMultiSelectionBounds(wx, wy);
          canvas.style.cursor = isHandleHovered ? "pointer" : canDragSelection ? "move" : "";
        }
      }

      if (e.touches?.length === 1 && this.pendingTableTouchTap) {
        const { wx, wy } = getPos(e);
        const threshold = 8 / Math.max(0.2, this.scale || 1);
        if (
          Math.hypot(
            wx - this.pendingTableTouchTap.startWx,
            wy - this.pendingTableTouchTap.startWy
          ) > threshold
        ) {
          this.pendingTableTouchTap.moved = true;
          // A drag must never prime the next gesture as a double tap.
          this.lastTableTap = null;
        }
      }

      // ---- 表の行高・列幅を罫線ドラッグで変更 ----
      if (this.isResizingTableCells) {
        e.preventDefault?.();
        const { wx, wy } = getPos(e);
        this._updateTableCellResize(wx, wy);
        return;
      }

      // ---- 表セルのドラッグ範囲選択 ----
      if (this.isSelectingTableCells && this.tableCellSelectionObject) {
        e.preventDefault?.();
        const { wx, wy } = getPos(e);
        const obj = this.tableCellSelectionObject;
        const cell = this._getTableCellAt(obj, wx, wy);
        const range = this.getSelectedTableCellRange();
        if (
          cell && range &&
          (cell.row !== range.focusRow || cell.col !== range.focusCol)
        ) {
          this._setTableCellSelection(
            obj,
            { row: range.anchorRow, col: range.anchorCol },
            cell
          );
        }
        return;
      }

      // ---- 消しゴムでの削除 ----
      if (this.isErasingTeacher || this.isErasingStroke) {
        e.preventDefault();
        const { wx, wy } = getPos(e);
        const currentEraserPoint = { x: wx, y: wy };
        const previousEraserPoint = this.lastEraserPoint || currentEraserPoint;
        this.lastEraserPoint = currentEraserPoint;

        // ★ 教員モードの消しゴム：教員注釈だけ削除
        if (this.isErasingTeacher) {
          if (this._eraseStrokesAlongPath(previousEraserPoint, currentEraserPoint, true)) {
            this.render();
          }

          const hitObj = this._hitTestObject(wx, wy);
          if (hitObj && hitObj.isTeacherAnnotation) {
            if (this.touchErasures) this.touchErasures.objects.add(hitObj);
            else this._deleteObject(hitObj);
            this.render();
          }

          return;
        }

        // ★ 一般用：手書きストロークなら誰のでも削除
        if (this.isErasingStroke) {
          if (this._eraseStrokesAlongPath(previousEraserPoint, currentEraserPoint)) {
            this.render();
          }
          return;
        }
      }


      if (this.laserTrail.active) {
        e.preventDefault();
        const { sx, sy, wx, wy } = getPos(e);
        const rect = canvas.getBoundingClientRect();
        if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
          this.laserTrail?.end();
        } else {
          this.laserTrail.move(wx, wy);
        }
        return;
      }

      // ---- ペン／蛍光ペンで描画中 ----
      if (this.isDrawingStroke && this.currentStroke) {
        e.preventDefault();
        const { wx, wy } = getPos(e);

        const points = this.currentStroke.points;
        if (points.length > 0) {
          const lastPt = points[points.length - 1];
          const dist = Math.hypot(wx - lastPt.x, wy - lastPt.y);
          if (dist < 2) return;
        }

        this.currentStroke.points.push({ x: wx, y: wy });
        this.render();
        return;
      }

      if (this.textPlacement) {
        e.preventDefault();
        const { wx, wy } = getPos(e);
        this._updateTextPlacement(wx, wy);
        this.render();
        return;
      }

      // ---- 図形描画中 ----
      if (this.isDrawingShape) {
        e.preventDefault();
        const { wx, wy } = getPos(e);
        this._updateShape(wx, wy, e.shiftKey);
        return;
      }

      // ======================================
      // ここから ドラッグ移動・ボックス選択・リサイズ
      // ======================================

      // ★ オブジェクト／ストロークのドラッグ移動（ツールに関係なく共通）
      if (this.isDraggingObj && this.dragStart) {
        e.preventDefault();
        const { wx, wy } = getPos(e);
        const dx = wx - this.dragStart.wx;
        const dy = wy - this.dragStart.wy;

        // 図形・テキストなど
        if (this.dragStart.objects) {
          this.dragStart.objects.forEach(entry => {
            entry.obj.x = entry.x + dx;
            entry.obj.y = entry.y + dy;
            if (entry.points && entry.obj.points) {
              entry.obj.points.forEach((p, i) => {
                const base = entry.points[i];
                p.x = base.x + dx;
                p.y = base.y + dy;
              });
            }
          });
        }

        // ★ ペンで描いたストローク
        if (this.dragStart.strokes) {
          this.dragStart.strokes.forEach(entry => {
            const stroke = entry.stroke;
            stroke.points.forEach((p, i) => {
              const base = entry.points[i];
              p.x = base.x + dx;
              p.y = base.y + dy;
            });
          });
        }

        this.render();
        return;
      }

      // ---- 以下は「選択ツール」のときだけ有効 ----
      if (this.tool === "select") {
        // ボックス選択中
        if (this.isBoxSelecting && this.selectionBoxStart) {
          e.preventDefault();
          const { wx, wy } = getPos(e);
          this.selectionBoxEnd = { x: wx, y: wy };
          this.render();
          return;
        }

        // オブジェクトのリサイズ
        if (this.isResizingObj && this.dragStart) {
          e.preventDefault();
          const { wx, wy } = getPos(e);

          if (this.dragStart.mode === "multi-selection-resize") {
            this._updateMultiSelectionResize(wx, wy, e.shiftKey);
            this.render();
            return;
          }

          if (
            this.dragStart.mode === "stroke-rotate" &&
            this.dragStart.strokes?.length === 1
          ) {
            const { cx, cy, startPointerAngle } = this.dragStart;
            const angle = Math.atan2(wy - cy, wx - cx) - startPointerAngle;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const entry = this.dragStart.strokes[0];
            entry.stroke.points = entry.points.map(point => {
              const dx = point.x - cx;
              const dy = point.y - cy;
              return {
                x: cx + dx * cos - dy * sin,
                y: cy + dx * sin + dy * cos
              };
            });
            this.render();
            return;
          }

          if (
            this.dragStart.mode === "stroke-resize" &&
            this.dragStart.strokes?.length === 1
          ) {
            const { bounds, anchorX, anchorY } = this.dragStart;
            const entry = this.dragStart.strokes[0];
            const left = Math.min(wx, anchorX);
            const top = Math.min(wy, anchorY);
            const width = Math.max(1 / this.scale, Math.abs(wx - anchorX));
            const height = Math.max(1 / this.scale, Math.abs(wy - anchorY));
            const scaleX = width / bounds.width;
            const scaleY = height / bounds.height;

            entry.stroke.points = entry.points.map(point => ({
              x: left + (point.x - bounds.x) * scaleX,
              y: top + (point.y - bounds.y) * scaleY
            }));
            // A stroke has one scalar width.  The geometric mean keeps its
            // apparent thickness proportional during uniform resizing and
            // gives a stable result for non-uniform corner drags.
            entry.stroke.width = Math.max(
              0.1,
              entry.width * Math.sqrt(Math.abs(scaleX * scaleY))
            );
            this.render();
            return;
          }

          if (!this.selectedObj) return;
          const obj = this.selectedObj;

          if (this.dragStart.shapeBefore) {
            this._updateShapeControl(obj, wx, wy, e.shiftKey);
            return;
          }

          // ★ ① 回転ハンドルをドラッグ中
          if (
            this.resizeHandle === "rotate" &&
            this.dragStart.mode === "rotate"
          ) {
            const { cx, cy, startAngle, startPointerAngle } = this.dragStart;
            const currentPointerAngle = Math.atan2(wy - cy, wx - cx);
            const delta = currentPointerAngle - startPointerAngle;
            obj.rotation = startAngle + delta;
            this.render();
            return;
          }

          // ★ ② 3D 図形の depth ハンドルをドラッグ中
          // ★ ② 3D 図形の depth ハンドルをドラッグ中
          if (
            this.resizeHandle === "depth" &&
            this.dragStart.mode === "depth"
          ) {
            // 円柱：depth は「つぶれ具合の割合」として扱う
            if (obj.kind === "cylinder" && this.dragStart.kind === "cylinder") {
              const { cy, baseRy, ratio0 } = this.dragStart;

              // ハンドルの上下ドラッグ量を「円のつぶれ具合」に反映
              const dy = wy - cy; // 中心からの縦方向の差
              // ちょっと感度を落とす（4 は適当なスケール）
              const deltaRatio = -dy / (baseRy * 4);

              let ratio = ratio0 + deltaRatio;
              // あまりつぶれすぎ / 立ちすぎないようにクランプ
              const minRatio = 0.12;
              const maxRatio = 0.6;
              ratio = Math.max(minRatio, Math.min(maxRatio, ratio));

              obj.depth = ratio; // ← 円柱では depth を「割合」として使う

              this.render();
              return;
            }

            // tri-prism / rect-prism：これまで通り「奥行き距離」として扱う
            const { frontX, frontY } = this.dragStart;
            const vx = wx - frontX;
            const vy = wy - frontY;

            // 理想的な方向ベクトルは (1, -1)（右上方向）
            // そこへの射影長 t ≒ depth とみなす
            const t = (vx - vy) / 2;
            obj.depth = Math.max(0, t);

            this.render();
            return;
          }


          // ★ 直線 / 矢印 / 相互矢印：両端ハンドルをドラッグしたとき
          if (
            (obj.kind === "line" || obj.kind === "arrow" || obj.kind === "double-arrow") &&
            (this.resizeHandle === "p0" || this.resizeHandle === "p1") &&
            this.dragStart.objects &&
            this.dragStart.objects.length > 0
          ) {
            const entry = this.dragStart.objects[0];
            let { x1, y1, x2, y2 } = entry;

            if (this.resizeHandle === "p0") {
              // 開始点をマウス位置に
              x1 = wx;
              y1 = wy;
            } else {
              // 終了点をマウス位置に
              x2 = wx;
              y2 = wy;
            }

            // モデルは「開始点 + ベクトル」として保持
            obj.x = x1;
            obj.y = y1;
            obj.width = x2 - x1;
            obj.height = y2 - y1;

            this.render();
            return;
          }



          // 頂点ドラッグで三角形の形状変更
          if (
            obj.kind === "triangle" &&
            this.resizeHandle &&
            this.resizeHandle.startsWith("p") &&
            obj.points &&
            obj.points.length === 3
          ) {
            const index = parseInt(this.resizeHandle.slice(1), 10);
            if (!Number.isNaN(index) && obj.points[index]) {
              obj.points[index] = { x: wx, y: wy };

              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              obj.points.forEach(p => {
                if (p.x < minX) minX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.x > maxX) maxX = p.x;
                if (p.y > maxY) maxY = p.y;
              });
              obj.x = minX;
              obj.y = minY;
              obj.width = maxX - minX;
              obj.height = maxY - minY;

              this.render();
            }
            return;
          }

          const {
            x,
            y,
            width,
            height,
            anchorX,
            anchorY,
            aspect
          } = this.dragStart;

          // Shift + ドラッグで縦横比固定
          if (e.shiftKey && aspect) {
            let dx = wx - anchorX;
            let dy = wy - anchorY;

            if (dx === 0 && dy === 0) return;

            const absDx = Math.abs(dx);
            const absDy = Math.abs(dy);

            let useWidth = true;
            if (absDx === 0 && absDy !== 0) {
              useWidth = false;
            } else if (absDy === 0 && absDx !== 0) {
              useWidth = true;
            } else if (width && height) {
              const scaleW = absDx / width;
              const scaleH = absDy / height;
              useWidth = scaleW >= scaleH;
            }

            let newAbsW, newAbsH;
            if (useWidth) {
              newAbsW = absDx || 1;
              newAbsH = newAbsW * aspect;
            } else {
              newAbsH = absDy || 1;
              newAbsW = newAbsH / aspect;
            }

            const signX = dx >= 0 ? 1 : -1;
            const signY = dy >= 0 ? 1 : -1;
            const newDx = newAbsW * signX;
            const newDy = newAbsH * signY;

            let nx, ny, nw, nh;

            if (newDx >= 0) {
              nx = anchorX;
              nw = newDx;
            } else {
              nx = anchorX + newDx;
              nw = -newDx;
            }

            if (newDy >= 0) {
              ny = anchorY;
              nh = newDy;
            } else {
              ny = anchorY + newDy;
              nh = -newDy;
            }

            obj.x = nx;
            obj.y = ny;
            obj.width = nw;
            obj.height = nh;
            this.render();
            return;
          }

          // 通常のリサイズ
          let nx = x;
          let ny = y;
          let nw = width;
          let nh = height;

          if (this.resizeHandle.includes("n")) {
            ny = wy;
            nh = height + (y - wy);
          }
          if (this.resizeHandle.includes("w")) {
            nx = wx;
            nw = width + (x - wx);
          }
          if (this.resizeHandle.includes("s")) {
            nh = wy - y;
          }
          if (this.resizeHandle.includes("e")) {
            nw = wx - x;
          }

          obj.x = nx;
          obj.y = ny;
          obj.width = nw;
          obj.height = nh;
          this.render();
          return;
        }
      }
    };


    const up = e => {
      if (this.pinch) {
        if (!e.touches) return;
        if (e.touches.length >= 2) startPinch(e.touches);
        else this.pinch = null;
        return;
      }
      if (pendingTouch && e.touches) {
        if (e.type === "touchend") down(pendingTouch);
        pendingTouch = null;
      }
      this.laserTrail?.end();
      if (this.textPlacement) {
        if (e.type === "touchcancel" || e.type === "mouseleave") {
          this.textPlacement = null;
          this.render();
          return;
        }
        const point = e.changedTouches?.[0] || e;
        const { wx, wy } = getPos(point);
        this._updateTextPlacement(wx, wy);
        const placement = this.textPlacement;
        this.textPlacement = null;
        const rect = this._normalizeRect({ x: placement.x, y: placement.y,
          width: placement.endX - placement.x, height: placement.endY - placement.y });
        this._createTextObject(placement.dragged ? rect.x : placement.x,
          placement.dragged ? rect.y : placement.y, "text",
          placement.dragged ? { width: Math.max(24, rect.width), height: Math.max(24, rect.height) } : null);
        return;
      }
      if (this.isPanning || e.type === "mouseleave") {
        canvas.style.cursor = "";
      }

      if (this.isResizingTableCells) {
        this._finishTableCellResize();
      }

      this.isSelectingTableCells = false;
      this.tableCellSelectionObject = null;

      this.isPanning = false;
      finishStroke();
      if (this.touchErasures) {
        const { strokes, objects } = this.touchErasures;
        this.touchErasures = null;
        for (const stroke of strokes) this._deleteStroke(stroke);
        for (const object of objects) this._deleteObject(object);
        if (strokes.size || objects.size) this.render();
      }

      if (this.isDrawingShape) {
        if (this.autoShapePoints && e.type !== "touchcancel") {
          const { wx, wy } = getPos(e.changedTouches?.[0] || e);
          this._updateShape(wx, wy);
        }
        this._finishShape();
      }

      if (this.isDraggingObj || this.isResizingObj) {
        const changedObjectsForAction = [];
        let changedStrokesForAction = false;

        if (this.isResizingObj && this.selectedObj?.kind === "youtube") {
          this._normalizeYouTubeObject(this.selectedObj);
        }
        if (this.isResizingObj && (this.selectedObj?.kind === "video" || this.selectedObj?.kind === "audio")) {
          this._normalizeVideoObject(this.selectedObj);
        }

        // ★ ここから：移動／リサイズの履歴を記録する ------------------
        if (this.dragStart) {
          if (this.dragStart.shapeBefore && this.selectedObj) {
            const before = this.dragStart.shapeBefore, after = this._shapeEditSnapshot(this.selectedObj);
            if (JSON.stringify(before) !== JSON.stringify(after)) {
              this.history.push({ kind: "transform", objects: [{ obj: this.selectedObj, before, after }], strokes: [] });
              this._markDirty();
              changedObjectsForAction.push(this.selectedObj);
            }
          }
          // ① 複数オブジェクト／ストロークのドラッグ移動
          if (this.dragStart.objects || this.dragStart.strokes) {
            const changedObjects = [];
            const changedStrokes = [];

            if (this.dragStart.objects) {
              this.dragStart.objects.forEach(entry => {
                const obj = entry.obj;
                if (!obj) return;

                const moved =
                  obj.x !== entry.x ||
                  obj.y !== entry.y ||
                  (entry.width != null && obj.width !== entry.width) ||
                  (entry.height != null && obj.height !== entry.height) ||
                  (entry.points && obj.points && obj.points.some((p, i) => {
                    const bp = entry.points[i];
                    return !bp || p.x !== bp.x || p.y !== bp.y;
                  }));

                if (moved) {
                  changedObjects.push({
                    obj,
                    before: {
                      x: entry.x,
                      y: entry.y,
                      width: entry.width != null ? entry.width : obj.width,
                      height: entry.height != null ? entry.height : obj.height,
                      points: entry.points
                        ? entry.points.map(p => ({ x: p.x, y: p.y }))
                        : null
                    },
                    after: {
                      x: obj.x,
                      y: obj.y,
                      width: obj.width,
                      height: obj.height,
                      points: obj.points
                        ? obj.points.map(p => ({ x: p.x, y: p.y }))
                        : null
                    }
                  });
                }
              });
            }

            if (this.dragStart.strokes) {
              this.dragStart.strokes.forEach(entry => {
                const stroke = entry.stroke;
                if (!stroke) return;
                const beforePts = entry.points || [];
                const afterPts = stroke.points || [];

                let moved = false;
                if (
                  beforePts.length !== afterPts.length ||
                  (entry.width != null && stroke.width !== entry.width)
                ) {
                  moved = true;
                } else {
                  for (let i = 0; i < beforePts.length; i++) {
                    const bp = beforePts[i];
                    const ap = afterPts[i];
                    if (!ap || bp.x !== ap.x || bp.y !== ap.y) {
                      moved = true;
                      break;
                    }
                  }
                }

                if (moved) {
                  changedStrokes.push({
                    stroke,
                    before: {
                      points: beforePts.map(p => ({ x: p.x, y: p.y })),
                      width: entry.width
                    },
                    after: {
                      points: afterPts.map(p => ({ x: p.x, y: p.y })),
                      width: stroke.width
                    }
                  });
                }
              });
            }

            if (changedObjects.length || changedStrokes.length) {
              this.history.push({
                kind: "transform",
                objects: changedObjects,
                strokes: changedStrokes
              });
              // ★ 追加：移動・変形があったので未保存フラグを立てる
              this._markDirty();
              changedObjectsForAction.push(...changedObjects.map(entry => entry.obj));
              changedStrokesForAction = changedStrokes.length > 0;
            }
          }
          // ② リサイズ（単一オブジェクト・ドラッグ開始時に x,y,width,height を持っている場合）
          else if (this.isResizingObj && this.selectedObj &&
            typeof this.dragStart.x === "number" &&
            typeof this.dragStart.y === "number" &&
            typeof this.dragStart.width === "number" &&
            typeof this.dragStart.height === "number") {

            const obj = this.selectedObj;
            const before = {
              x: this.dragStart.x,
              y: this.dragStart.y,
              width: this.dragStart.width,
              height: this.dragStart.height
            };
            const after = {
              x: obj.x,
              y: obj.y,
              width: obj.width,
              height: obj.height
            };

            const changed =
              before.x !== after.x ||
              before.y !== after.y ||
              before.width !== after.width ||
              before.height !== after.height;

            if (changed) {
              this.history.push({
                kind: "transform",
                objects: [{ obj, before, after }],
                strokes: []
              });

              // ★ 追加：リサイズでも未保存フラグを立てる
              this._markDirty();
              changedObjectsForAction.push(obj);
            }
          }
        }
        // ★ ここまで：履歴記録 ------------------

        // 回転・3D奥行き調整など、専用 dragStart を使う単体リサイズも同期する。
        if (
          this.isResizingObj &&
          this.selectedObj &&
          changedObjectsForAction.length === 0 &&
          !changedStrokesForAction
        ) {
          changedObjectsForAction.push(this.selectedObj);
        }

        if (this.onAction) {
          changedObjectsForAction.forEach(object => {
            this.onAction({ type: "modify", object });
          });
          if (changedStrokesForAction) {
            this.onAction({ type: "refresh" });
          }
        }

        this.isDraggingObj = false;
        this.isResizingObj = false;
        this.resizeHandle = null;
        this.dragStart = null;
      }


      if (this.isErasingTeacher) {
        this.isErasingTeacher = false;
      }
      // ★ 一般用消しゴムフラグも解除
      if (this.isErasingStroke) {
        this.isErasingStroke = false;
      }
      this.lastEraserPoint = null;


      if (this.isBoxSelecting && this.selectionBoxStart && this.selectionBoxEnd) {
        const sx = Math.min(this.selectionBoxStart.x, this.selectionBoxEnd.x);
        const sy = Math.min(this.selectionBoxStart.y, this.selectionBoxEnd.y);
        const ex = Math.max(this.selectionBoxStart.x, this.selectionBoxEnd.x);
        const ey = Math.max(this.selectionBoxStart.y, this.selectionBoxEnd.y);

        const selectedObjects = [];
        for (const o of this.objects) {
          const { x, y, width, height } = this._normalizeRect(o);
          const ox1 = x;
          const oy1 = y;
          const ox2 = x + width;
          const oy2 = y + height;

          const intersect =
            ox1 <= ex && ox2 >= sx && oy1 <= ey && oy2 >= sy;

          if (intersect) {
            selectedObjects.push(o);
          }
        }

        const selectedStrokes = [];
        for (const st of this.strokes) {
          if (!st.points || st.points.length === 0) continue;
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const p of st.points) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
          }
          const intersect =
            minX <= ex && maxX >= sx && minY <= ey && maxY >= sy;
          if (intersect) {
            selectedStrokes.push(st);
          }
        }

        this.multiSelectedObjects = selectedObjects;
        this.multiSelectedStrokes = selectedStrokes;
        this.selectedStroke = selectedStrokes[0] || null;

        const textObj =
          selectedObjects.find(o => o.kind === "text" || o.kind === "link") || null;
        this.selectedObj = textObj || (selectedObjects[0] || null);
        this.selectedTableCell = null;
        this.selectedTableRange = null;

        this._fireSelectionChange();

        this.isBoxSelecting = false;
        this.selectionBoxStart = null;
        this.selectionBoxEnd = null;
        this.render();
      }
      if (e.type === "touchend" && this.pendingTableTouchTap) {
        const tap = this.pendingTableTouchTap;
        this.pendingTableTouchTap = null;
        if (tap.moved) {
          this.lastTableTap = null;
        } else if (tap.isDoubleTap) {
          this.lastTableTap = null;
          this._setTableCellSelection(tap.object, { row: tap.row, col: tap.col });
          // The formatting flyout would cover the cell on the left of the board.
          this.onToolChange?.("select");
          this._openTableCellEditor(tap.object, tap.row, tap.col);
          this.render();
        } else {
          this.lastTableTap = {
            objectId: tap.objectId,
            row: tap.row,
            col: tap.col,
            time: Date.now()
          };
        }
      } else if (e.type === "touchcancel") {
        this.pendingTableTouchTap = null;
        this.lastTableTap = null;
      }

    };

    const dbl = e => {
      if (this.tool !== "select") return;
      const { wx, wy } = getPos(e);
      const hit = this._hitTestObject(wx, wy);
      if (!hit) return;

      if (hit.kind === "link" && hit.url) {
        openHttpUrl(hit.url);
        return;
      }

      if (hit.kind === "youtube") {
        this._setSelected(hit);
        this.activateYouTubePlayer(hit);
        return;
      }

      if (hit.kind === "video" || hit.kind === "audio") {
        this._setSelected(hit);
        this.activateVideoPlayer(hit);
        return;
      }

      this._setSelected(hit);
      this._activateToolForObject(hit);

      if (hit.kind === "text" || hit.kind === "sticky") {
        this._openTextEditorForObject(hit);
      }
      if (hit.kind === "table") {
        const cell = this._getTableCellAt(hit, wx, wy) || { row: 0, col: 0 };
        this.selectedTableCell = cell;
        this._openTableCellEditor(hit, cell.row, cell.col);
        this.onRequestToolSettings?.("table");
      }
    };

    this._listen(canvas, "mousedown", down);
    this._listen(canvas, "mousemove", move);
    this._listen(canvas, "mouseup", up);
    this._listen(canvas, "mouseleave", up);
    this._listen(canvas, "dblclick", dbl);

    this._listen(canvas, "contextmenu", e => e.preventDefault());
    const finishTap = e => {
      const tap = selectionTouch;
      selectionTouch = null;
      const end = e.changedTouches?.[0];
      const now = Date.now();
      if (!tap || tap.moved || now - tap.time > 500 || !tap.object ||
          !["text", "sticky", "link"].includes(tap.object.kind) ||
          (end && Math.hypot(end.clientX - tap.x, end.clientY - tap.y) > 12)) {
        lastTap = null;
        return;
      }
      if (lastTap?.object === tap.object && now - lastTap.time < 450 &&
          Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) <= 28) {
        lastTap = null;
        this.activateTouchSelection();
      } else {
        lastTap = { ...tap, time: now };
      }
    };

    const handleTouch = event => {
      event.preventDefault();
      let e = event;
      const active = Array.from(event.touches);
      const pen = active.find(t => t.touchType === "stylus");
      // Only the active Pencil owns the gesture. Ignore palm contacts even
      // when they are first in the touch list or remain after the Pencil lifts.
      if (stylusId !== null || pen) {
        if (stylusId === null) {
          if (event.type !== "touchstart") return;
          if (active.length > 1 || this.pinch) cancelTouch();
          stylusId = pen.identifier;
          ignoreRemaining = false;
        } else if (event.type === "touchstart") {
          return;
        }
        const point = active.find(t => t.identifier === stylusId);
        if (event.type === "touchend" || event.type === "touchcancel") {
          if (point) return;
          ignoreRemaining = active.length > 0;
        } else if (!point) return;
        e = {
          type: event.type, touches: point ? [point] : [],
          changedTouches: Array.from(event.changedTouches || []).filter(t => t.identifier === stylusId),
          preventDefault: () => event.preventDefault()
        };
        if (!point) stylusId = null;
      } else if (ignoreRemaining) {
        if (!active.length) ignoreRemaining = false;
        return;
      }
      if (e.type === "touchcancel") {
        ignoreRemaining = active.length > 0;
        cancelTouch();
      } else if (e.type === "touchstart") {
        touchStart(e);
      } else if (e.type === "touchmove") {
        move(e);
      } else {
        up(e);
        finishTap(e);
      }
    };
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
      this._listen(canvas, type, handleTouch, { passive: false });
    }
    this._listen(window, "blur", () => this.laserTrail.end());
    this._listen(document, "visibilitychange", () => {
      if (document.hidden) this.laserTrail?.end();
    });

    const wheel = e => {
      e.preventDefault();
      if (this.pinch || this.isDrawingStroke || this.isErasingTeacher || this.isErasingStroke) return;
      const rect = canvas.getBoundingClientRect();
      const mode = e.deltaMode;
      const dx = e.deltaX * (mode === 1 ? 16 : mode === 2 ? rect.width : 1);
      const dy = e.deltaY * (mode === 1 ? 16 : mode === 2 ? rect.height : 1);
      if (e.ctrlKey || e.metaKey) {
        if (!dy) return;
        // トラックパッドの小さな入力には比例し、大きなホイール入力も1段分に抑える。
        const steps = -Math.tanh(dy / 12);
        this._zoomAtScreenPoint(e.clientX - rect.left, e.clientY - rect.top, this.scale * WHEEL_ZOOM_FACTOR ** steps);
      } else if (e.shiftKey && !dx) {
        this._panBy(-dy, 0);
      } else {
        this._panBy(-dx, -dy);
      }
    };
    this._listen(canvas, "wheel", wheel, { passive: false });
  }

  _placeTableAt(wx, wy) {
    const obj = {
      id: this._newEntityId("object"),
      kind: "table",
      x: wx,
      y: wy,
      width: 320,
      height: 80,
      rows: 2,
      cols: 2,
      colWidths: [160, 160],
      rowHeights: [40, 40],
      cells: [],
      locked: false
    };
    this._normalizeTableObject(obj);
    this.selectedTableCell = { row: 0, col: 0 };
    this._addObject(obj);
    if (this.onAction) this.onAction({ type: "object", object: obj });
    this.setTool("select");
    this.render();
    this._openTableCellEditor(obj, 0, 0);
  }

  _snapshotTable(obj) {
    return {
      rows: obj.rows,
      cols: obj.cols,
      width: obj.width,
      height: obj.height,
      colWidths: [...(obj.colWidths || [])],
      rowHeights: [...(obj.rowHeights || [])],
      cells: JSON.parse(JSON.stringify(obj.cells || []))
    };
  }

  _restoreTableSnapshot(obj, snapshot) {
    if (!obj || !snapshot) return;
    obj.rows = snapshot.rows;
    obj.cols = snapshot.cols;
    obj.width = snapshot.width;
    obj.height = snapshot.height;
    obj.colWidths = [...(snapshot.colWidths || [])];
    obj.rowHeights = [...(snapshot.rowHeights || [])];
    obj.cells = JSON.parse(JSON.stringify(snapshot.cells || []));
    this._normalizeTableObject(obj);
  }

  _addTableRow(obj) {
    if (!obj || obj.kind !== "table" || obj.locked) return;
    this._normalizeTableObject(obj);
    if (obj.rows >= 50) return;
    const before = this._snapshotTable(obj);
    const rowHeight = obj.rowHeights[obj.rows - 1] || Math.abs(obj.height) / obj.rows;
    for (let col = 0; col < obj.cols; col += 1) {
      obj.cells.push(this._createDefaultTableCell());
    }
    obj.rows += 1;
    obj.rowHeights.push(rowHeight);
    obj.height = Math.sign(obj.height || 1) * (Math.abs(obj.height) + rowHeight);
    const after = this._snapshotTable(obj);
    this.history.push({ kind: "edit-table", object: obj, before, after });
    this._markDirty();
    if (this.onAction) this.onAction({ type: "modify", object: obj });
    this._fireSelectionChange();
  }

  _addTableColumn(obj) {
    if (!obj || obj.kind !== "table" || obj.locked) return;
    this._normalizeTableObject(obj);
    if (obj.cols >= 50) return;
    const before = this._snapshotTable(obj);
    const oldCols = obj.cols;
    const colWidth = obj.colWidths[oldCols - 1] || Math.abs(obj.width) / oldCols;
    const nextCells = [];
    for (let row = 0; row < obj.rows; row += 1) {
      for (let col = 0; col < oldCols; col += 1) {
        nextCells.push(obj.cells[row * oldCols + col]);
      }
      nextCells.push(this._createDefaultTableCell());
    }
    obj.cols += 1;
    obj.colWidths.push(colWidth);
    obj.cells = nextCells;
    obj.width = Math.sign(obj.width || 1) * (Math.abs(obj.width) + colWidth);
    const after = this._snapshotTable(obj);
    this.history.push({ kind: "edit-table", object: obj, before, after });
    this._markDirty();
    if (this.onAction) this.onAction({ type: "modify", object: obj });
    this._fireSelectionChange();
  }

  _wrapTextLines(text, maxWidth, fontSize, fontFamily, bold) {
    // ※ この関数は現在未使用のようなので、必要になったら ctx を引数で受け取る形に直してください
    const lines = [];
    let current = "";
    for (const ch of text) {
      const test = current + ch;
      // ctx.measureText を使うには ctx を引数で渡す必要があります
      // ここでは仮に maxWidth だけで折り返さない簡易実装にしておきます
      current = test;
    }
    if (current) lines.push(current);
    return lines;
  }

  _drawStamp(obj, x, y, width, height) {
    const ctx = this.ctx;
    const inset = Math.min(width, height) * 0.04;
    drawStamp(
      ctx,
      obj.stampKey || "star-yellow",
      x + inset,
      y + inset,
      width - inset * 2,
      height - inset * 2,
      () => this.render()
    );
  }

  render() {
    this._updateTextCountLabel();
    this._refreshRunningTimers();
    this._ensureTimerTicker();
    const w = this.canvas.width;
    const h = this.canvas.height;
    const dpr = this.dpr || 1;

    if (this.strokeCanvas.width !== w || this.strokeCanvas.height !== h) {
      this.strokeCanvas.width = w;
      this.strokeCanvas.height = h;
    }

    const sctx = this.strokeCtx;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, w, h);
    sctx.imageSmoothingEnabled = true;

    sctx.setTransform(
      this.scale * dpr,
      0,
      0,
      this.scale * dpr,
      this.offsetX * dpr,
      this.offsetY * dpr
    );

    this._renderStrokes(sctx, this.strokes);
    if (this.touchStroke) this._renderStrokes(sctx, [this.touchStroke]);

    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = "source-over";

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;

    ctx.setTransform(
      this.scale * dpr,
      0,
      0,
      this.scale * dpr,
      this.offsetX * dpr,
      this.offsetY * dpr
    );

    if (this.showGrid) {
      const gridStep = this.backgroundStyle === "ruled" ? 80 : 240;
      const invScale = 1 / this.scale;
      const left = -this.offsetX * invScale;
      const top = -this.offsetY * invScale;
      const right = (w / dpr - this.offsetX) * invScale;
      const bottom = (h / dpr - this.offsetY) * invScale;
      const startX = Math.floor(left / gridStep) * gridStep;
      const endX = Math.ceil(right / gridStep) * gridStep;
      const startY = Math.floor(top / gridStep) * gridStep;
      const endY = Math.ceil(bottom / gridStep) * gridStep;

      // Draw in device pixels so the grid stays crisp on every zoom level and DPR.
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = this.backgroundStyle === "ruled"
        ? "rgba(115, 145, 190, 0.32)" : "rgba(140, 171, 216, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; this.backgroundStyle !== "ruled" && x <= endX; x += gridStep) {
        const screenX = Math.round((x * this.scale + this.offsetX) * dpr) + 0.5;
        ctx.moveTo(screenX, 0);
        ctx.lineTo(screenX, h);
      }
      for (let y = startY; y <= endY; y += gridStep) {
        const screenY = Math.round((y * this.scale + this.offsetY) * dpr) + 0.5;
        ctx.moveTo(0, screenY);
        ctx.lineTo(w, screenY);
      }
      ctx.stroke();
      if (this.backgroundStyle === "grid") {
        // Keep the existing 240-unit grid and add subtle 24-unit reference dots.
        // Thin dots when zoomed out, bounding the work by viewport pixels.
        const dotStep = 24 * Math.max(1, Math.ceil(12 / (24 * this.scale)));
        const dotSize = Math.max(1, dpr);
        ctx.fillStyle = "rgba(114, 166, 237, 0.42)";
        for (let x = Math.floor(left / dotStep) * dotStep; x <= right; x += dotStep) {
          for (let y = Math.floor(top / dotStep) * dotStep; y <= bottom; y += dotStep) {
            ctx.fillRect(Math.round((x * this.scale + this.offsetX) * dpr),
              Math.round((y * this.scale + this.offsetY) * dpr), dotSize, dotSize);
          }
        }
      }
      ctx.restore();
    }

    if (this.bgCanvas.width > 0 && this.bgCanvas.height > 0) {
      ctx.drawImage(this.bgCanvas, 0, 0);
    }

    this.handleRects = [];
    this.tableControlRects = [];

    this._renderObjects(ctx, this.objects);
    if (this.touchShape) this._renderObjects(ctx, [this.touchShape]);

    if (this.pendingData) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      this._renderStrokes(ctx, this.pendingData.strokes);
      this._renderObjects(ctx, this.pendingData.objects);
      ctx.restore();
    }

    this._renderOverlays(ctx);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    if (this.strokeCanvas.width > 0 && this.strokeCanvas.height > 0) {
      ctx.drawImage(this.strokeCanvas, 0, 0);
    }
    this._syncYouTubePlayerOverlay();
    this._syncVideoPlayerOverlay();
    this.laserTrail?.render();
    this.onViewRender?.();
  }

  _renderStrokes(ctx, strokes) {
    if (!strokes) return;
    for (const stroke of strokes) {
      if (this.touchErasures?.strokes.has(stroke)) continue;
      const pts = stroke.points;
      if (!pts || pts.length === 0) continue;

      if (stroke.type === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = stroke.width;
        ctx.globalAlpha = 1;
      } else if (stroke.type === "highlighter") {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width;
        // The color already carries the intended transparency. Applying
        // globalAlpha here as well made new strokes only about 12% opaque.
        ctx.globalAlpha = 1;
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width;
        ctx.globalAlpha = 1;
      }

      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();

      if (pts.length === 2 && pts[0].x === pts[1].x && pts[0].y === pts[1].y) {
        ctx.fillStyle = ctx.strokeStyle;
        ctx.arc(pts[0].x, pts[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      if (pts.length < 3) {
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
      } else {
        ctx.moveTo(pts[0].x, pts[0].y);
        let i;
        for (i = 1; i < pts.length - 2; i++) {
          const xc = (pts[i].x + pts[i + 1].x) / 2;
          const yc = (pts[i].y + pts[i + 1].y) / 2;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
        }
        ctx.quadraticCurveTo(
          pts[i].x,
          pts[i].y,
          pts[i + 1].x,
          pts[i + 1].y
        );
      }
      ctx.stroke();
    }
  }

  _drawTableBorder(ctx, x1, y1, x2, y2, border) {
    const normalized = this._cloneTableBorder(border);
    if (normalized.style === "none" || normalized.width <= 0) return;
    ctx.save();
    ctx.strokeStyle = normalized.color;
    ctx.lineWidth = normalized.width;
    ctx.lineCap = normalized.style === "dotted" ? "round" : "butt";
    if (normalized.style === "dashed") {
      ctx.setLineDash([8, 5]);
    } else if (normalized.style === "dotted") {
      ctx.setLineDash([1, Math.max(3, normalized.width * 2.2)]);
    } else {
      ctx.setLineDash([]);
    }

    const drawLine = (ax, ay, bx, by) => {
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    };
    if (normalized.style === "double") {
      const offset = Math.max(1.5, normalized.width * 0.9);
      const horizontal = Math.abs(y2 - y1) <= Math.abs(x2 - x1);
      ctx.lineWidth = Math.max(1, normalized.width * 0.65);
      if (horizontal) {
        drawLine(x1, y1 - offset, x2, y2 - offset);
        drawLine(x1, y1 + offset, x2, y2 + offset);
      } else {
        drawLine(x1 - offset, y1, x2 - offset, y2);
        drawLine(x1 + offset, y1, x2 + offset, y2);
      }
    } else {
      drawLine(x1, y1, x2, y2);
    }
    ctx.restore();
  }

  _renderTableCellText(ctx, cell, x, y, width, height) {
    const fontSize = cell.fontSize || 16;
    const fontFamily = cell.fontFamily || "system-ui";
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 1, y + 1, Math.max(0, width - 2), Math.max(0, height - 2));
    ctx.clip();
    ctx.font = `${cell.bold ? "bold " : ""}${fontSize}px ${fontFamily}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = cell.textColor || "#111827";
    const padding = 8;
    const maxWidth = Math.max(8, width - padding * 2);
    const lines = [];
    for (const raw of String(cell.text || "").split("\n")) {
      if (!raw) {
        lines.push("");
        continue;
      }
      let current = "";
      for (const ch of raw) {
        const test = current + ch;
        if (current && ctx.measureText(test).width > maxWidth) {
          lines.push(current);
          current = ch;
        } else {
          current = test;
        }
      }
      lines.push(current);
    }
    const align = cell.textAlign || "left";
    ctx.textAlign = align;
    const tx = align === "center"
      ? x + width / 2
      : align === "right"
        ? x + width - padding
        : x + padding;
    let ty = y + padding;
    for (const line of lines) {
      if (ty + fontSize > y + height) break;
      ctx.fillText(line, tx, ty);
      ty += fontSize * 1.35;
    }
    ctx.restore();
  }

  _renderTable(ctx, obj, x, y, width, height, isSelected) {
    this._normalizeTableObject(obj);
    const colMetrics = this._getTableColumnMetrics(obj, width);
    const rowMetrics = this._getTableRowMetrics(obj, height);
    for (let row = 0; row < obj.rows; row += 1) {
      const rowMetric = rowMetrics[row];
      const cellHeight = rowMetric.height;
      for (let col = 0; col < obj.cols; col += 1) {
        const cell = this._getTableCell(obj, row, col);
        const colMetric = colMetrics[col];
        const cellWidth = colMetric.width;
        const cellX = x + colMetric.offset;
        const cellY = y + rowMetric.offset;
        ctx.save();
        ctx.fillStyle = cell.fill || "#ffffff";
        ctx.fillRect(cellX, cellY, cellWidth, cellHeight);
        ctx.restore();
        this._renderTableCellText(ctx, cell, cellX, cellY, cellWidth, cellHeight);

        this._drawTableBorder(ctx, cellX, cellY, cellX + cellWidth, cellY, cell.borders.top);
        this._drawTableBorder(ctx, cellX, cellY, cellX, cellY + cellHeight, cell.borders.left);
        if (row === obj.rows - 1) {
          this._drawTableBorder(
            ctx,
            cellX,
            cellY + cellHeight,
            cellX + cellWidth,
            cellY + cellHeight,
            cell.borders.bottom
          );
        }
        if (col === obj.cols - 1) {
          this._drawTableBorder(
            ctx,
            cellX + cellWidth,
            cellY,
            cellX + cellWidth,
            cellY + cellHeight,
            cell.borders.right
          );
        }
      }
    }

    if (isSelected && this.selectedObj === obj && this.selectedTableCell) {
      const range = this.getSelectedTableCellRange();
      if (!range) return;
      const startColMetric = colMetrics[range.minCol];
      const endColMetric = colMetrics[range.maxCol];
      const startRowMetric = rowMetrics[range.minRow];
      const endRowMetric = rowMetrics[range.maxRow];
      const selectionX = x + startColMetric.offset;
      const selectionY = y + startRowMetric.offset;
      const selectionWidth = endColMetric.offset + endColMetric.width - startColMetric.offset;
      const selectionHeight = endRowMetric.offset + endRowMetric.height - startRowMetric.offset;
      ctx.save();
      ctx.fillStyle = "rgba(47, 143, 190, 0.10)";
      ctx.strokeStyle = "#2f8fbe";
      ctx.lineWidth = 2 / this.scale;
      ctx.setLineDash([5 / this.scale, 3 / this.scale]);
      ctx.fillRect(selectionX, selectionY, selectionWidth, selectionHeight);
      ctx.strokeRect(selectionX, selectionY, selectionWidth, selectionHeight);

      if (range.count > 1) {
        const focusColMetric = colMetrics[range.focusCol];
        const focusMetric = rowMetrics[range.focusRow];
        ctx.strokeStyle = "rgba(36, 120, 184, 0.95)";
        ctx.lineWidth = 1.5 / this.scale;
        ctx.setLineDash([]);
        ctx.strokeRect(
          x + focusColMetric.offset,
          y + focusMetric.offset,
          focusColMetric.width,
          focusMetric.height
        );
      }
      ctx.restore();
    }
  }

  _renderYouTubeCard(ctx, obj, x, y, width, height) {
    const radius = Math.max(14, Math.min(width, height) * 0.055);
    const playRadius = Math.max(28, Math.min(width, height) * 0.16);
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const inset = Math.max(10, Math.min(width, height) * 0.045);

    ctx.save();
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 2 / this.scale;
    ctx.shadowColor = "rgba(15, 23, 42, 0.24)";
    ctx.shadowBlur = 14 / this.scale;
    ctx.shadowOffsetY = 5 / this.scale;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.stroke();

    const headerHeight = Math.max(36, height * 0.18);
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x + inset, y + inset, width - inset * 2, headerHeight, radius * 0.55);
    } else {
      ctx.rect(x + inset, y + inset, width - inset * 2, headerHeight);
    }
    ctx.fill();

    ctx.fillStyle = "#f8fafc";
    ctx.font = `700 ${Math.max(14, Math.min(20, height * 0.07))}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("YouTube 動画", x + inset * 1.6, y + inset + headerHeight / 2);

    ctx.fillStyle = "#ff0033";
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(
        centerX - playRadius * 1.15,
        centerY - playRadius * 0.72,
        playRadius * 2.3,
        playRadius * 1.44,
        playRadius * 0.34
      );
    } else {
      ctx.rect(
        centerX - playRadius * 1.15,
        centerY - playRadius * 0.72,
        playRadius * 2.3,
        playRadius * 1.44
      );
    }
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(centerX - playRadius * 0.22, centerY - playRadius * 0.38);
    ctx.lineTo(centerX - playRadius * 0.22, centerY + playRadius * 0.38);
    ctx.lineTo(centerX + playRadius * 0.46, centerY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#e2e8f0";
    ctx.font = `600 ${Math.max(12, Math.min(17, height * 0.055))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(
      this.allowYouTubePlayback
        ? "クリックしてプレーヤーを読み込む"
        : "動画プレーヤー（再生は各端末で操作）",
      centerX,
      y + height - Math.max(40, height * 0.18)
    );

    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 ${Math.max(10, Math.min(13, height * 0.043))}px ui-monospace, monospace`;
    ctx.fillText(`動画ID: ${obj.videoId || "不明"}`, centerX, y + height - Math.max(18, height * 0.075));
    ctx.restore();
  }

  _renderVideoCard(ctx, obj, x, y, width, height) {
    const radius = Math.max(14, Math.min(width, height) * 0.055);
    const playRadius = Math.max(28, Math.min(width, height) * 0.16);
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const inset = Math.max(10, Math.min(width, height) * 0.045);

    ctx.save();
    ctx.fillStyle = "#102633";
    ctx.strokeStyle = obj.assetLoadError ? "#f87171" : "#8fc7d8";
    ctx.lineWidth = 2 / this.scale;
    ctx.shadowColor = "rgba(15, 23, 42, 0.24)";
    ctx.shadowBlur = 14 / this.scale;
    ctx.shadowOffsetY = 5 / this.scale;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.stroke();

    const headerHeight = Math.max(36, height * 0.18);
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x + inset, y + inset, width - inset * 2, headerHeight, radius * 0.55);
    } else {
      ctx.rect(x + inset, y + inset, width - inset * 2, headerHeight);
    }
    ctx.fill();

    ctx.fillStyle = "#f8fafc";
    ctx.font = `700 ${Math.max(14, Math.min(20, height * 0.07))}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(obj.kind === "audio" ? "音声" : "ローカル動画", x + inset * 1.6, y + inset + headerHeight / 2);

    ctx.fillStyle = obj.videoObjectUrl ? "#2f8fbe" : "#64748b";
    ctx.beginPath();
    ctx.arc(centerX, centerY, playRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(centerX - playRadius * 0.22, centerY - playRadius * 0.38);
    ctx.lineTo(centerX - playRadius * 0.22, centerY + playRadius * 0.38);
    ctx.lineTo(centerX + playRadius * 0.46, centerY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#dbeafe";
    ctx.font = `600 ${Math.max(11, Math.min(16, height * 0.052))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    const status = obj.assetLoadError
      ? "メディアを読み込めませんでした"
      : this.allowVideoPlayback
        ? "再生ボタンをクリック"
        : "メディア（再生は各端末で操作）";
    ctx.fillText(status, centerX, y + height - Math.max(40, height * 0.18));

    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 ${Math.max(10, Math.min(13, height * 0.043))}px system-ui, sans-serif`;
    const label = String(obj.fileName || "動画");
    const maxLabelWidth = Math.max(80, width - inset * 3);
    let clipped = label;
    while (clipped.length > 4 && ctx.measureText(clipped).width > maxLabelWidth) {
      clipped = `${clipped.slice(0, -4)}…`;
    }
    ctx.fillText(clipped, centerX, y + height - Math.max(18, height * 0.075));
    ctx.restore();
  }

  _renderObjects(ctx, objects) {
    if (!objects) return;
    for (const obj of objects) {
      if (this.touchErasures?.objects.has(obj)) continue;
      const kind = obj.kind;

      // ★ デフォルトは「そのまま」の座標
      let x = obj.x;
      let y = obj.y;
      let width = obj.width;
      let height = obj.height;

      // ★ 直線・矢印・相互矢印のときだけは
      //    「ドラッグ開始 → 終了」の向きをそのまま使いたいので、
      //    _normalizeRect を適用しない
      if (kind !== "line" && kind !== "arrow" && kind !== "double-arrow") {
        ({ x, y, width, height } = this._normalizeRect(obj));
      }

      const isSelected =
        this.multiSelectedObjects &&
        this.multiSelectedObjects.includes(obj);
      const strokeColor = obj.stroke || "#111827";
      const fillColor = obj.fill || "transparent";
      const strokeWidth = obj.strokeWidth || 2;

      if (kind === "table") {
        this._renderTable(ctx, obj, x, y, width, height, isSelected);
      }

      else if (
        kind === "image" &&
        this._isImageSourceReady(obj.image)
      ) {
        ctx.save();

        if (obj.sourceType === "pdf-page") {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
        }

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.drawImage(obj.image, x, y, width, height);
        ctx.restore();
      }


      if (kind === "line" || kind === "arrow" || kind === "double-arrow") {
        const x1 = x;
        const y1 = y;
        const x2 = x + width;
        const y2 = y + height;
        const length = Math.hypot(width, height);
        const headLen = Math.max(10, strokeWidth * 3) / this.scale;
        const headDepth = headLen * Math.cos(Math.PI / 6);
        const startInset = kind === "double-arrow" ? headDepth : 0;
        const endInset = kind === "line" ? 0 : headDepth;
        const ux = length ? width / length : 0;
        const uy = length ? height / length : 0;

        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.lineCap = "round";
        // Stop the shaft at each head's base so its round cap cannot protrude
        // through the tip. Very short arrows need only their heads.
        if (kind === "line" || length > startInset + endInset) {
          ctx.moveTo(x1 + ux * startInset, y1 + uy * startInset);
          ctx.lineTo(x2 - ux * endInset, y2 - uy * endInset);
          ctx.stroke();
        }

        if (kind === "arrow" || kind === "double-arrow") {
          const angle = Math.atan2(y2 - y1, x2 - x1);
          // Keep thin arrows at the familiar size, then grow the head with the shaft.
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(
            x2 - headLen * Math.cos(angle - Math.PI / 6),
            y2 - headLen * Math.sin(angle - Math.PI / 6)
          );
          ctx.lineTo(
            x2 - headLen * Math.cos(angle + Math.PI / 6),
            y2 - headLen * Math.sin(angle + Math.PI / 6)
          );
          ctx.lineTo(x2, y2);
          ctx.fillStyle = strokeColor;
          ctx.fill();
        }
        if (kind === "double-arrow") {
          const angle = Math.atan2(y1 - y2, x1 - x2);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(
            x1 - headLen * Math.cos(angle - Math.PI / 6),
            y1 - headLen * Math.sin(angle - Math.PI / 6)
          );
          ctx.lineTo(
            x1 - headLen * Math.cos(angle + Math.PI / 6),
            y1 - headLen * Math.sin(angle + Math.PI / 6)
          );
          ctx.lineTo(x1, y1);
          ctx.fillStyle = strokeColor;
          ctx.fill();
        }
        ctx.restore();
      }

      else if (obj.curve || obj.shapeVertices) {
        ctx.save();
        const angle = obj.rotation || 0, cx = x+width/2, cy = y+height/2;
        ctx.translate(cx,cy); ctx.rotate(angle); ctx.translate(-cx,-cy);
        ctx.strokeStyle = strokeColor; ctx.fillStyle = fillColor; ctx.lineWidth = strokeWidth / this.scale;
        ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.beginPath();
        const vertices = obj.curve
          ? Array.from({length: Math.min(2049, Math.max(129, Math.ceil((obj.curve.frequency || 8)*24)))}, (_,i) => i)
          : obj.shapeVertices;
        if (obj.curve) {
          for (let i=0; i<vertices.length; i++) {
            const p = curvePoint(obj, i/(vertices.length-1));
            if (i===0) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
          }
        } else {
          vertices.forEach((p,i) => { if(i===0) ctx.moveTo(x+p.x*width,y+p.y*height); else ctx.lineTo(x+p.x*width,y+p.y*height); });
          ctx.closePath(); ctx.fill();
        }
        ctx.stroke(); ctx.restore();
      }

      else if (kind === "rect") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.fillRect(x, y, width, height);
        ctx.strokeRect(x, y, width, height);
        ctx.restore();
      }


      else if (kind === "rounded-rect") {
        ctx.save();
        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }
        const radius = Math.min(Math.abs(width), Math.abs(height)) * 0.16;
        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
        else ctx.rect(x, y, width, height);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // ★ ellipse（円・楕円）
      else if (kind === "ellipse") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.beginPath();
        ctx.ellipse(
          x + width / 2,
          y + height / 2,
          Math.abs(width) / 2,
          Math.abs(height) / 2,
          0,
          obj.arcStart || 0,
          (obj.arcStart || 0) + (obj.arcSweep ?? 2 * Math.PI)
        );
        if ((obj.arcSweep ?? 2 * Math.PI) >= 2 * Math.PI - .001) ctx.fill();
        ctx.stroke();
        ctx.restore();
      }


      else if (kind === "triangle") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.beginPath();
        ctx.moveTo(x + width / 2, y);
        ctx.lineTo(x, y + height);
        ctx.lineTo(x + width, y + height);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }


      else if (["diamond", "parallelogram", "trapezoid", "pentagon", "hexagon"].includes(kind)) {
        ctx.save();
        const angle = obj.rotation || 0;
        const cx = x + width / 2;
        const cy = y + height / 2;
        if (angle) {
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        let points;
        if (kind === "diamond") {
          points = [
            { x: cx, y }, { x: x + width, y: cy },
            { x: cx, y: y + height }, { x, y: cy }
          ];
        } else if (kind === "parallelogram") {
          const inset = width * 0.2;
          points = [
            { x: x + inset, y }, { x: x + width, y },
            { x: x + width - inset, y: y + height }, { x, y: y + height }
          ];
        } else if (kind === "trapezoid") {
          const inset = width * 0.2;
          points = [
            { x: x + inset, y }, { x: x + width - inset, y },
            { x: x + width, y: y + height }, { x, y: y + height }
          ];
        } else {
          const sides = kind === "pentagon" ? 5 : 6;
          points = Array.from({ length: sides }, (_, index) => {
            const startAngle = kind === "pentagon" ? -Math.PI / 2 : 0;
            const a = startAngle + index * Math.PI * 2 / sides;
            return {
              x: cx + Math.cos(a) * Math.abs(width) / 2,
              y: cy + Math.sin(a) * Math.abs(height) / 2
            };
          });
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        ctx.lineJoin = "round";
        ctx.beginPath();
        points.forEach((point, index) => {
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      else if (kind === "tri-prism") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;

        // 前面の三角形（triangle と同じ）
        const front = [
          { x: x + width / 2, y: y },
          { x: x, y: y + height },
          { x: x + width, y: y + height }
        ];

        // 奥側へのオフセット（depth 利用。なければ幅の 0.3 倍）
        const depth = obj.depth != null ? obj.depth : Math.min(width, height) * 0.3;
        const dx = depth;
        const dy = -depth;

        const back = front.map(p => ({
          x: p.x + dx,
          y: p.y + dy
        }));

        const drawFace = (points, alpha = 1) => {
          ctx.save();
          ctx.globalAlpha = fillColor === "transparent" ? 0 : alpha;
          ctx.beginPath();
          points.forEach((point, index) => {
            if (index === 0) ctx.moveTo(point.x, point.y);
            else ctx.lineTo(point.x, point.y);
          });
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };

        // 奥の面から描くと、面の重なりが自然に見える。
        drawFace(back, 0.42);
        drawFace([front[0], front[2], back[2], back[0]], 0.62);
        drawFace([front[1], front[2], back[2], back[1]], 0.78);
        drawFace(front, 0.94);

        [back, front].forEach(face => {
          ctx.beginPath();
          face.forEach((point, index) => {
            if (index === 0) ctx.moveTo(point.x, point.y);
            else ctx.lineTo(point.x, point.y);
          });
          ctx.closePath();
          ctx.stroke();
        });
        front.forEach((point, index) => {
          ctx.beginPath();
          ctx.moveTo(point.x, point.y);
          ctx.lineTo(back[index].x, back[index].y);
          ctx.stroke();
        });

        ctx.restore();
      }

      // ★ 直方体（rect-prism）
      else if (kind === "rect-prism") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;

        const depth = obj.depth != null ? obj.depth : Math.min(width, height) * 0.3;
        const dx = depth;
        const dy = -depth;

        // 前面の四角形
        const front = {
          x1: x,
          y1: y,
          x2: x + width,
          y2: y + height
        };

        // 奥側の四角形
        const back = {
          x1: x + dx,
          y1: y + dy,
          x2: x + width + dx,
          y2: y + height + dy
        };

        const cornersFront = [
          { x: front.x1, y: front.y1 },
          { x: front.x2, y: front.y1 },
          { x: front.x2, y: front.y2 },
          { x: front.x1, y: front.y2 }
        ];
        const cornersBack = [
          { x: back.x1, y: back.y1 },
          { x: back.x2, y: back.y1 },
          { x: back.x2, y: back.y2 },
          { x: back.x1, y: back.y2 }
        ];

        const fillFace = (points, alpha) => {
          if (fillColor === "transparent") return;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          points.forEach((point, index) => {
            if (index === 0) ctx.moveTo(point.x, point.y);
            else ctx.lineTo(point.x, point.y);
          });
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };

        fillFace(cornersBack, 0.38);
        fillFace([cornersFront[0], cornersFront[1], cornersBack[1], cornersBack[0]], 0.58);
        fillFace([cornersFront[1], cornersFront[2], cornersBack[2], cornersBack[1]], 0.7);
        fillFace(cornersFront, 0.94);

        [cornersBack, cornersFront].forEach(face => {
          ctx.beginPath();
          face.forEach((point, index) => {
            if (index === 0) ctx.moveTo(point.x, point.y);
            else ctx.lineTo(point.x, point.y);
          });
          ctx.closePath();
          ctx.stroke();
        });
        cornersFront.forEach((point, index) => {
          ctx.beginPath();
          ctx.moveTo(point.x, point.y);
          ctx.lineTo(cornersBack[index].x, cornersBack[index].y);
          ctx.stroke();
        });

        ctx.restore();
      }

      // ★ 円柱（cylinder）
      else if (kind === "cylinder") {
        ctx.save();

        // ✅ ここで回転を反映：中心で回してから描画
        const angle = obj.rotation || 0;
        if (angle) {
          const cxCenter = x + width / 2;
          const cyCenter = y + height / 2;
          ctx.translate(cxCenter, cyCenter);
          ctx.rotate(angle);
          ctx.translate(-cxCenter, -cyCenter);
        }

        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;

        const cx = x + width / 2;
        const rx = Math.abs(width) / 2;
        const h = Math.abs(height);

        // ★ depth を「つぶれ具合（0〜1）」として扱う
        let ry;
        const defaultRy = Math.min(rx, h / 6);

        if (typeof obj.depth === "number" && obj.depth > 0 && obj.depth < 1.0) {
          const minRatio = 0.12;
          const maxRatio = 0.6;
          const ratio = Math.max(minRatio, Math.min(maxRatio, obj.depth));
          ry = rx * ratio;
        } else {
          // depth が無い／おかしい場合は従来ロジック
          ry = defaultRy;
        }

        // 念のため高さが極端に小さいときのガード
        if (h <= 2 * ry) {
          ry = h / 4;
        }

        const topY = y + ry;
        const bottomY = y + height - ry;
        const sideHeight = bottomY - topY;

        // 側面は少し淡くし、上面を明るくして奥行きを読み取りやすくする。
        if (sideHeight > 0 && fillColor !== "transparent") {
          ctx.save();
          ctx.globalAlpha = 0.78;
          ctx.fillRect(x, topY, width, sideHeight);
          ctx.restore();
        }

        // 側面の縦線
        ctx.beginPath();
        ctx.moveTo(x, topY);
        ctx.lineTo(x, bottomY);
        ctx.moveTo(x + width, topY);
        ctx.lineTo(x + width, bottomY);
        ctx.stroke();

        // 上面の楕円
        ctx.beginPath();
        ctx.ellipse(cx, topY, rx, ry, 0, 0, 2 * Math.PI);
        if (fillColor !== "transparent") {
          ctx.save();
          ctx.globalAlpha = 0.95;
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();

        // 下面は手前側を実線、隠れる奥側を破線にする。
        ctx.beginPath();
        ctx.ellipse(cx, bottomY, rx, ry, 0, 0, Math.PI);
        ctx.stroke();
        ctx.save();
        ctx.setLineDash([5 / this.scale, 5 / this.scale]);
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.ellipse(cx, bottomY, rx, ry, 0, Math.PI, 2 * Math.PI);
        ctx.stroke();
        ctx.restore();

        ctx.restore();
      }






      else if (kind === "star") {
        ctx.save();
        const angle = obj.rotation || 0;
        if (angle) {
          const centerX = x + width / 2;
          const centerY = y + height / 2;
          ctx.translate(centerX, centerY);
          ctx.rotate(angle);
          ctx.translate(-centerX, -centerY);
        }
        ctx.fillStyle = fillColor;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth / this.scale;
        const cx = x + width / 2;
        const cy = y + height / 2;
        const outerRadius = Math.min(Math.abs(width), Math.abs(height)) / 2;
        const innerRadius = outerRadius / 2.5;
        const spikes = 5;
        let rot = (Math.PI / 2) * 3;
        let step = Math.PI / spikes;

        ctx.beginPath();
        ctx.moveTo(cx, cy - outerRadius);
        for (let i = 0; i < spikes; i++) {
          let tx = cx + Math.cos(rot) * outerRadius;
          let ty = cy + Math.sin(rot) * outerRadius;
          ctx.lineTo(tx, ty);
          rot += step;

          tx = cx + Math.cos(rot) * innerRadius;
          ty = cy + Math.sin(rot) * innerRadius;
          ctx.lineTo(tx, ty);
          rot += step;
        }
        ctx.lineTo(cx, cy - outerRadius);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      else if (kind === "timer") {
        const now = Date.now();
        const remaining = getTimerRemainingSeconds(obj, now);
        const layout = this._timerControlLayout(obj);
        const isAlarming = !!obj.timerAlarmActive;
        const pulse = isAlarming ? (Math.sin(now / 105) + 1) / 2 : 0;
        const radius = Math.max(12, Math.min(width, height) * 0.055);

        ctx.save();
        if (isAlarming) {
          ctx.shadowColor = `rgba(239, 68, 68, ${0.45 + pulse * 0.4})`;
          ctx.shadowBlur = 18 + pulse * 18;
        } else {
          ctx.shadowColor = "rgba(15, 23, 42, 0.2)";
          ctx.shadowBlur = 12;
          ctx.shadowOffsetY = 5;
        }
        ctx.fillStyle = isAlarming
          ? `rgba(254, 226, 226, ${0.88 + pulse * 0.12})`
          : "#f8fafc";
        ctx.strokeStyle = isAlarming ? "#ef4444" : "#94a3b8";
        ctx.lineWidth = (isAlarming ? 4 : 2) / this.scale;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
        else ctx.rect(x, y, width, height);
        ctx.fill();
        ctx.stroke();
        ctx.shadowColor = "transparent";

        const headerSize = Math.max(11, Math.min(16, height * 0.06));
        ctx.font = `700 ${headerSize}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = isAlarming ? "#b91c1c" : "#475569";
        ctx.fillText(isAlarming ? "🔔 TIME UP!" : "TIMER", x + width / 2, y + Math.max(17, height * 0.075));

        const drawButton = (rect, label, options = {}) => {
          const buttonRadius = Math.max(8, Math.min(rect.width, rect.height) * 0.18);
          ctx.fillStyle = options.fill || "#ffffff";
          ctx.strokeStyle = options.stroke || "#cbd5e1";
          ctx.lineWidth = 1.5 / this.scale;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(rect.x, rect.y, rect.width, rect.height, buttonRadius);
          } else {
            ctx.rect(rect.x, rect.y, rect.width, rect.height);
          }
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = options.color || "#334155";
          ctx.font = `${options.weight || 700} ${Math.max(12, Math.min(18, rect.height * 0.38))}px system-ui, -apple-system, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(label, rect.x + rect.width / 2, rect.y + rect.height / 2);
        };

        drawButton(layout.minuteUp, "▲ 1分");
        drawButton(layout.secondUp, "▲ 1秒");
        drawButton(layout.minuteDown, "▼ 1分");
        drawButton(layout.secondDown, "▼ 1秒");

        const display = layout.display;
        ctx.fillStyle = isAlarming ? "#450a0a" : "#0f172a";
        ctx.strokeStyle = isAlarming ? "#ef4444" : "#334155";
        ctx.lineWidth = 2 / this.scale;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(display.x, display.y, display.width, display.height, Math.max(8, display.height * 0.16));
        } else {
          ctx.rect(display.x, display.y, display.width, display.height);
        }
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isAlarming ? "#fecaca" : "#f8fafc";
        ctx.font = `700 ${Math.max(30, Math.min(54, display.height * 0.72))}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(formatTimerSeconds(remaining), display.x + display.width / 2, display.y + display.height / 2);

        const isRunning = obj.timerState === "running";
        drawButton(layout.startPause, isRunning ? "Ⅱ 一時停止" : "▶ スタート", {
          fill: isRunning ? "#fff7ed" : "#e6fffb",
          stroke: isRunning ? "#fb923c" : "#14b8a6",
          color: isRunning ? "#c2410c" : "#0f766e"
        });
        drawButton(layout.reset, "↺ リセット", {
          fill: "#f1f5f9",
          stroke: "#94a3b8",
          color: "#334155"
        });

        if (isAlarming) {
          ctx.strokeStyle = `rgba(239, 68, 68, ${0.35 + pulse * 0.55})`;
          ctx.lineWidth = (3 + pulse * 3) / this.scale;
          ctx.beginPath();
          const ringInset = -8 - pulse * 8;
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(
              x + ringInset,
              y + ringInset,
              width - ringInset * 2,
              height - ringInset * 2,
              radius + 6
            );
          } else {
            ctx.rect(x + ringInset, y + ringInset, width - ringInset * 2, height - ringInset * 2);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      else if (kind === "stamp") {
        const key = obj.stampKey || "star-yellow";

        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cx = x + width / 2;
          const cy = y + height / 2;
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.translate(-cx, -cy);
        }

        const inset = Math.min(width, height) * 0.04;
        drawStamp(
          ctx,
          key,
          x + inset,
          y + inset,
          width - inset * 2,
          height - inset * 2,
          () => this.render()
        );
        ctx.restore();
      }


      else if (kind === "youtube") {
        this._renderYouTubeCard(ctx, obj, x, y, width, height);
      }

      else if (kind === "video" || kind === "audio") {
        this._renderVideoCard(ctx, obj, x, y, width, height);
      }


      else if (kind === "text" || kind === "sticky" || kind === "link") {
        ctx.save();

        const angle = obj.rotation || 0;
        if (angle) {
          const cxCenter = x + width / 2;
          const cyCenter = y + height / 2;
          ctx.translate(cxCenter, cyCenter);
          ctx.rotate(angle);
          ctx.translate(-cxCenter, -cyCenter);
        }

        if (kind === "sticky") {
          ctx.fillStyle = fillColor;
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1 / this.scale;
          ctx.shadowColor = "rgba(0,0,0,0.15)";
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 3;
          ctx.fillRect(x, y, width, height);
          ctx.shadowColor = "transparent";
          ctx.strokeRect(x, y, width, height);
        }

        const fontSize = obj.fontSize || 16;
        const fontFamily = obj.fontFamily || "system-ui";
        const bold = obj.bold ? "bold " : "";
        // The canvas already has the board zoom transform applied.  Keeping
        // these values in world units makes text zoom with its text box.
        ctx.font = `${bold}${fontSize}px ${fontFamily}`;
        ctx.textBaseline = "top";

        // ★ 追加：文字色（textColor）優先
        let textColor = obj.textColor;
        if (!textColor) {
          if (kind === "link") {
            textColor = "#2563eb";
          } else if (kind === "sticky") {
            textColor = "#111827";
          } else {
            textColor = (obj.stroke && obj.stroke !== "transparent") ? obj.stroke : "#111827";
          }
        }
        ctx.fillStyle = textColor;

        const padding = 8;
        const lineHeight = 1.4;

        const vertical = kind !== "link" && obj.writingMode === "vertical-rl";
        if (kind === "text" && obj.borderVisible) {
          ctx.save();
          const borderWidth = Math.max(1, Math.min(12, Number(obj.borderWidth) || 2));
          ctx.strokeStyle = obj.borderColor || "#111827";
          ctx.lineWidth = borderWidth;
          ctx.lineCap = obj.borderStyle === "dotted" ? "round" : "butt";
          ctx.setLineDash(obj.borderStyle === "dashed" ? [borderWidth * 4, borderWidth * 2]
            : obj.borderStyle === "dotted" ? [0, borderWidth * 2.5] : []);
          ctx.strokeRect(x, y, width, height);
          ctx.restore();
        }

        // ★ 自動改行：ボックス幅に合わせてテキストを折り返す
        const maxTextWidth = Math.max(10, width - padding * 2);
        const rawLines = vertical ? [] : (obj.text || "").split("\n");
        const lines = [];

        for (const raw of rawLines) {
          // 空行はそのまま保持
          if (raw === "") {
            lines.push("");
            continue;
          }

          let current = "";
          for (const ch of raw) {
            const test = current + ch;
            const w = ctx.measureText(test).width;
            if (w > maxTextWidth && current !== "") {
              lines.push(current);
              current = ch;
            } else {
              current = test;
            }
          }
          if (current !== "" || raw === "") {
            lines.push(current);
          }
        }

        let ty = y + padding;


        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, width, height);
        ctx.clip();

        // ★ 追加：テキスト配置
        const align = obj.textAlign || "left";

        if (vertical) {
          this._renderVerticalText(ctx, obj, x, y, width, height);
          ty = y + height; // Keep the count badge outside vertical text columns.
        }
        for (const line of vertical ? [] : lines) {
          let tx;
          if (align === "center") {
            ctx.textAlign = "center";
            tx = x + width / 2;
          } else if (align === "right") {
            ctx.textAlign = "right";
            tx = x + width - padding;
          } else {
            ctx.textAlign = "left";
            tx = x + padding;
          }

          ctx.fillText(line, tx, ty);
          ty += fontSize * lineHeight;
        }

        // リンクの下線（配置に合わせる）
        if (kind === "link") {
          const text = obj.text || "";
          const tw = ctx.measureText(text).width;
          let ux1, ux2;
          const uy = ty - fontSize * 0.2;

          if (align === "center") {
            const cx = x + width / 2;
            ux1 = cx - tw / 2;
            ux2 = cx + tw / 2;
          } else if (align === "right") {
            ux2 = x + width - padding;
            ux1 = ux2 - tw;
          } else {
            ux1 = x + padding;
            ux2 = ux1 + tw;
          }

          ctx.beginPath();
          ctx.strokeStyle = "#2563eb";
          ctx.lineWidth = 1 / this.scale;
          ctx.moveTo(ux1, uy);
          ctx.lineTo(ux2, uy);
          ctx.stroke();
        }

        ctx.restore();
        if (obj.showWordCount && this.editingObj !== obj && (kind === "text" || kind === "sticky")) {
          const label = formatTextCount(obj.text);
          ctx.font = "12px system-ui";
          ctx.textAlign = "right";
          ctx.textBaseline = "top";
          // Use the lower-right whitespace; put the badge just below a full
          // box so enabling this view option never covers or changes content.
          const countY = ty + 18 <= y + height - 4 ? y + height - 18 : y + height + 3;
          const countWidth = Math.min(width, ctx.measureText(label).width + 8);
          ctx.fillStyle = "rgba(255,255,255,0.92)";
          ctx.fillRect(x + width - countWidth, countY - 1, countWidth, 16);
          ctx.fillStyle = "#475569";
          ctx.fillText(label, x + width - 4, countY, Math.max(1, width - 8));
        }

        ctx.restore();
      }
    }
  }

  _renderOverlays(ctx) {
    if (this.textPlacement?.dragged) {
      const p = this.textPlacement;
      ctx.save();
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1 / this.scale;
      ctx.setLineDash([5 / this.scale, 3 / this.scale]);
      ctx.strokeRect(p.x, p.y, p.endX - p.x, p.endY - p.y);
      ctx.restore();
    }
    // ---- ボックス選択の描画 ----
    if (this.isBoxSelecting && this.selectionBoxStart && this.selectionBoxEnd) {
      const sx = Math.min(this.selectionBoxStart.x, this.selectionBoxEnd.x);
      const sy = Math.min(this.selectionBoxStart.y, this.selectionBoxEnd.y);
      const ex = Math.max(this.selectionBoxStart.x, this.selectionBoxEnd.x);
      const ey = Math.max(this.selectionBoxStart.y, this.selectionBoxEnd.y);
      const rw = ex - sx;
      const rh = ey - sy;

      ctx.save();
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1 / this.scale;
      ctx.setLineDash([4 / this.scale, 2 / this.scale]);
      ctx.strokeRect(sx, sy, rw, rh);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(59,130,246,0.08)";
      ctx.fillRect(sx, sy, rw, rh);
      ctx.restore();
    }

    // ---- ストローク選択枠の描画 ----
    if (this.multiSelectedStrokes && this.multiSelectedStrokes.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#f97316";
      ctx.lineWidth = 1.2 / this.scale;
      ctx.setLineDash([4 / this.scale, 2 / this.scale]);

      for (const st of this.multiSelectedStrokes) {
        const bounds = this._getStrokeBounds(st);
        if (bounds) ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
      }

      ctx.setLineDash([]);
      ctx.restore();
    }

    if (this.autoShapePoints?.length) {
      ctx.save(); ctx.strokeStyle = this.shapeDefaults?.stroke || "#111827";
      ctx.lineWidth = (this.shapeDefaults?.strokeWidth || 3) / this.scale;
      ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath();
      this.autoShapePoints.forEach((p,i) => { if(i===0) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y); });
      ctx.stroke(); ctx.restore();
    }

    // ---- リサイズハンドルの描画 ----
    const multiSelectionBounds = this.tool === "select"
      ? this._getMultiSelectionBounds()
      : null;
    if (multiSelectionBounds) {
      this._drawMultiSelectionResizeHandles(ctx, multiSelectionBounds);
    } else {
      // 単体選択ではオブジェクト固有の回転・奥行きハンドルも表示する。
      if (
        this.tool === "select" &&
        this.multiSelectedObjects &&
        this.multiSelectedObjects.length === 1 &&
        this.selectedObj
      ) {
        this._drawResizeHandles(ctx, this.selectedObj);
        if (this.selectedObj.kind === "table") {
          this._drawTableControls(ctx, this.selectedObj);
        }
      }
      const selectedStroke = this._getSingleSelectedStroke();
      if (this.tool === "select" && selectedStroke) {
        this._drawStrokeResizeHandles(ctx, selectedStroke);
      }
    }
  }


  _drawMultiSelectionResizeHandles(ctx, bounds) {
    if (!bounds) return;
    const { x, y, width, height } = bounds;
    const handleSizePx = 10;
    const dpr = this.dpr || window.devicePixelRatio || 1;
    const sizeWorld = handleSizePx / (this.scale * (this.touchInput ? 1 : dpr));
    const halfWorld = sizeWorld / 2;
    const corners = [
      { name: "nw", wx: x, wy: y },
      { name: "ne", wx: x + width, wy: y },
      { name: "se", wx: x + width, wy: y + height },
      { name: "sw", wx: x, wy: y + height }
    ];

    ctx.save();
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5 / this.scale;
    ctx.setLineDash([6 / this.scale, 3 / this.scale]);
    ctx.strokeRect(x, y, width, height);
    ctx.setLineDash([]);
    ctx.restore();

    corners.forEach(corner => {
      const screen = this._worldToScreen(corner.wx, corner.wy);
      this.handleRects.push({
        name: corner.name,
        x: screen.x - handleSizePx / 2,
        y: screen.y - handleSizePx / 2,
        size: handleSizePx
      });
      ctx.save();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5 / this.scale;
      ctx.fillRect(corner.wx - halfWorld, corner.wy - halfWorld, sizeWorld, sizeWorld);
      ctx.strokeRect(corner.wx - halfWorld, corner.wy - halfWorld, sizeWorld, sizeWorld);
      ctx.restore();
    });
  }


  // ★ 選択中オブジェクトのリサイズ＆回転ハンドル描画
  _drawStrokeResizeHandles(ctx, stroke) {
    if (!stroke || stroke.locked) return;
    const bounds = this._getStrokeBounds(stroke);
    if (!bounds) return;

    const { x, y, width, height } = bounds;
    const handleSizePx = 10;
    const dpr = this.dpr || window.devicePixelRatio || 1;
    const sizeWorld = handleSizePx / (this.scale * (this.touchInput ? 1 : dpr));
    const halfWorld = sizeWorld / 2;
    const corners = [
      { name: "nw", wx: x, wy: y },
      { name: "ne", wx: x + width, wy: y },
      { name: "se", wx: x + width, wy: y + height },
      { name: "sw", wx: x, wy: y + height }
    ];

    for (const corner of corners) {
      const screen = this._worldToScreen(corner.wx, corner.wy);
      this.handleRects.push({
        name: corner.name,
        x: screen.x - handleSizePx / 2,
        y: screen.y - handleSizePx / 2,
        size: handleSizePx
      });
      ctx.save();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1 / this.scale;
      ctx.fillRect(corner.wx - halfWorld, corner.wy - halfWorld, sizeWorld, sizeWorld);
      ctx.strokeRect(corner.wx - halfWorld, corner.wy - halfWorld, sizeWorld, sizeWorld);
      ctx.restore();
    }

    const rotateWx = x + width / 2;
    const rotateWy = y - 40 / this.scale;
    const rotateScreen = this._worldToScreen(rotateWx, rotateWy);
    this.handleRects.push({
      name: "rotate",
      x: rotateScreen.x - handleSizePx / 2,
      y: rotateScreen.y - handleSizePx / 2,
      size: handleSizePx
    });
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#f97316";
    ctx.lineWidth = 1 / this.scale;
    ctx.beginPath();
    ctx.arc(rotateWx, rotateWy, sizeWorld * 0.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawTableControls(ctx, obj) {
    if (!obj || obj.kind !== "table" || obj.locked) return;
    const { x, y, width, height } = this._normalizeRect(obj);
    const radiusPx = 15;
    const hitSizePx = 44;
    const radiusWorld = radiusPx / this.scale;
    const offsetWorld = 25 / this.scale;
    const controls = [
      {
        action: "add-column",
        label: "+",
        wx: x + width + offsetWorld,
        wy: y + height / 2,
        title: "列を追加"
      },
      {
        action: "add-row",
        label: "+",
        wx: x + width / 2,
        wy: y + height + offsetWorld,
        title: "行を追加"
      }
    ];

    controls.forEach(control => {
      const screen = this._worldToScreen(control.wx, control.wy);
      this.tableControlRects.push({
        ...control,
        object: obj,
        x: screen.x - hitSizePx / 2,
        y: screen.y - hitSizePx / 2,
        size: hitSizePx
      });
      ctx.save();
      ctx.fillStyle = "#2f8fbe";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 / this.scale;
      ctx.shadowColor = "rgba(42, 58, 70, 0.22)";
      ctx.shadowBlur = 8 / this.scale;
      ctx.beginPath();
      ctx.arc(control.wx, control.wy, radiusWorld, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = `bold ${20 / this.scale}px system-ui`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(control.label, control.wx, control.wy - 1 / this.scale);
      ctx.restore();
    });
  }

  _drawResizeHandles(ctx, obj) {
    if (!obj) return;
    if (obj.locked) return;

    const kind = obj.kind;

    // ハンドルの見た目サイズ（画面上の px）
    const handleSizePx = 10;
    const dpr = this.dpr || window.devicePixelRatio || 1;
    const sizeWorld = handleSizePx / (this.scale * (this.touchInput ? 1 : dpr));
    const halfWorld = sizeWorld / 2;

    for (const control of this._shapeEditControls(obj)) {
      const screen = this._worldToScreen(control.x, control.y);
      this.handleRects.push({name:control.name, x:screen.x-12, y:screen.y-12, size:24});
      ctx.save(); ctx.fillStyle = "#ffffff"; ctx.strokeStyle = control.name === "shape-period" ? "#9333ea" : "#0891b2";
      ctx.lineWidth = 2 / this.scale; ctx.beginPath(); ctx.arc(control.x,control.y,6/this.scale,0,Math.PI*2);
      ctx.fill(); ctx.stroke(); ctx.restore();
    }

    // ==== 1) 線・矢印・相互矢印 → 両端だけ（現状維持） ====
    if (kind === "line" || kind === "arrow" || kind === "double-arrow") {
      const x1 = obj.x;
      const y1 = obj.y;
      const x2 = obj.x + obj.width;
      const y2 = obj.y + obj.height;

      const endpoints = [
        { name: "p0", wx: x1, wy: y1 }, // 開始点
        { name: "p1", wx: x2, wy: y2 }  // 終了点
      ];

      for (const p of endpoints) {
        const screen = this._worldToScreen(p.wx, p.wy);
        this.handleRects.push({
          name: p.name,
          x: screen.x - handleSizePx / 2,
          y: screen.y - handleSizePx / 2,
          size: handleSizePx
        });

        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#3b82f6";
        ctx.lineWidth = 1 / this.scale;
        ctx.beginPath();
        ctx.rect(
          p.wx - halfWorld,
          p.wy - halfWorld,
          sizeWorld,
          sizeWorld
        );
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      return; // ← 線系はここで終わり
    }

    // ==== 2) それ以外の図形 → 四隅のリサイズハンドル ====
    const { x, y, width, height } = this._normalizeRect(obj);

    // 内部ボタンをiPadでも44px前後に保つため、タイマーは固定サイズで配置する。
    if (kind === "timer") return;

    const corners = [
      { name: "nw", wx: x, wy: y },
      { name: "ne", wx: x + width, wy: y },
      { name: "se", wx: x + width, wy: y + height },
      { name: "sw", wx: x, wy: y + height }
    ];

    for (const c of corners) {
      const screen = this._worldToScreen(c.wx, c.wy);
      this.handleRects.push({
        name: c.name,
        x: screen.x - handleSizePx / 2,
        y: screen.y - handleSizePx / 2,
        size: handleSizePx
      });

      ctx.save();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1 / this.scale;
      ctx.beginPath();
      ctx.rect(
        c.wx - halfWorld,
        c.wy - halfWorld,
        sizeWorld,
        sizeWorld
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 表はセルの向きを保つため回転させない。右端・下端には専用の追加ボタンを描く。
    if (kind === "table" || kind === "youtube" || (kind === "video" || kind === "audio")) return;

    // ==== 3) 回転ハンドル（全図形共通・線以外） ====
    //   ※ ここでは「バウンディングボックスの上側」に固定で出します
    //     （回転していても、常に“見た目の上”にある必要はない、という割り切り版）
    const cx = x + width / 2;
    const topY = y;

    const offsetWorld = 40 / this.scale;        // オブジェクトからの距離（ワールド）
    const rotateWx = cx;
    const rotateWy = topY - offsetWorld;        // 上方向に少し離す

    // 当たり判定用
    const rotateScreen = this._worldToScreen(rotateWx, rotateWy);
    this.handleRects.push({
      name: "rotate",
      x: rotateScreen.x - handleSizePx / 2,
      y: rotateScreen.y - handleSizePx / 2,
      size: handleSizePx
    });

    // 描画（回転ハンドルはオレンジの丸）
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#f97316"; // オレンジ
    ctx.lineWidth = 1 / this.scale;
    ctx.beginPath();
    ctx.arc(rotateWx, rotateWy, sizeWorld * 0.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // ==== 4) 3D 図形には depth 用ハンドルを追加（現状のまま＋α） ====
    // ★ 3) 3D 図形には depth 用ハンドルを追加
    if (kind === "tri-prism" || kind === "rect-prism") {
      // tri-prism / rect-prism はこれまで通り「奥行き距離」として扱う
      const depth = obj.depth != null ? obj.depth : 40;
      const dx = depth;
      const dy = -depth;

      // 前面右上（正面の右上頂点）
      const frontTopRight = { wx: x + width, wy: y };
      // 奥側右上（そこに depth 分ずれる）
      const backTopRight = {
        wx: frontTopRight.wx + dx,
        wy: frontTopRight.wy + dy
      };

      const screen = this._worldToScreen(backTopRight.wx, backTopRight.wy);
      this.handleRects.push({
        name: "depth",
        x: screen.x - handleSizePx / 2,
        y: screen.y - handleSizePx / 2,
        size: handleSizePx
      });

      ctx.save();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#10b981"; // depth 用
      ctx.lineWidth = 1 / this.scale;
      ctx.beginPath();
      ctx.rect(
        backTopRight.wx - halfWorld,
        backTopRight.wy - halfWorld,
        sizeWorld,
        sizeWorld
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (kind === "cylinder") {
      // ★ 円柱だけは「視点角度（楕円のつぶれ具合）」用ハンドル
      //    → 図形の右側中央から少し右に出す
      const offsetWorld = 30 / this.scale;
      const wx = x + width + offsetWorld;
      const wy = y + height / 2;

      const screen = this._worldToScreen(wx, wy);
      this.handleRects.push({
        name: "depth",
        x: screen.x - handleSizePx / 2,
        y: screen.y - handleSizePx / 2,
        size: handleSizePx
      });

      ctx.save();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#10b981"; // depth 用（緑）
      ctx.lineWidth = 1 / this.scale;
      ctx.beginPath();
      ctx.rect(
        wx - halfWorld,
        wy - halfWorld,
        sizeWorld,
        sizeWorld
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }
}
