import { replaceMaterialIcons } from "./ui-icons.js?v=library-files-1";
import { indexLibrary, keyOf, titleOf, parentOf, visibleItems, availableFolder } from "./library-model.mjs";
import { node, icon, button, iconButton, makePopup, dialog, notify } from "./library-controls.mjs";
import { bindLibraryInput } from "./library-input.mjs?ipad=20261222";
import { libraryActions } from "./library-actions.mjs?v=loading-20261222";

const views = [
  ["files","ファイル","folder_open"], ["favorites","お気に入り","star"],
  ["recent","最近使用したファイル","clock"], ["trash","ゴミ箱","delete"]
];
const colors = [["標準",null],["青","#246bf2"],["緑","#168462"],["オレンジ","#b66004"],["赤","#cd4352"],["紫","#8655bc"]];
const time = value => value && new Date(value).toLocaleString("ja-JP", { month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit" });
function preference(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function remember(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Preferences are optional. */ }
}

export async function mountExplorer(options) {
  const { root, panel, controls, owner, klass, api, previews, signal, canEdit, renderPreview, syncBoard } = options;
  const key = ["classWhiteboard.library.v1",klass.id,owner.role,owner.studentId,options.accountId,canEdit ? "own" : "roster"].join(".");
  const saved = preference(key);
  const originalBoardId = canEdit ? options.currentId() : null;
  const state = { folder:typeof saved.folder === "string" ? saved.folder : "", sort:saved.sort || "lastUpdated", ascending:!!saved.ascending,
    size:saved.size || "medium", layout:saved.layout || "grid", view:"files", keyword:"" };
  const back = [], forward = [];
  const toolbar = node("div","lib-toolbar");
  const path = node("nav","lib-path lib-folders-path");
  const selection = node("div","lib-selection");
  const results = node("section","lib-results");
  const popup = makePopup(signal);
  const search = node("input","lib-search");
  search.type = "search";
  search.placeholder = "ファイル・フォルダーを検索";
  search.setAttribute("aria-label","ファイルを検索");
  search.addEventListener("input", () => { state.keyword = search.value.trim(); render(); });
  const create = button("新規作成", () => popup.show(create,newRows()),"lib-action lib-new primary","add");
  const tools = iconButton("表示と並べ替え", settings,"sliders","lib-action lib-tools");
  const model = libraryActions({ ...options,state,reload,render,navigate,preview });
  const { execute } = model;
  const input = bindLibraryInput({
    panel,results,signal,state,popup,canEdit,get:k => state.index.byKey.get(k),
    showActions,showBlank,execute,selectedChanged,navigate,
    requestDrop:model.requestDrop,folderForDrop:model.movable
  });
  const viewControls = [];
  for (const [id,label,symbol] of views) {
    if (!canEdit && id !== "files") continue;
    const tab = button(label, () => navigate("",id),"lib-view",symbol);
    tab.dataset.view = id;
    viewControls.push(tab);
    toolbar.append(tab);
  }
  if (!canEdit) toolbar.hidden = true;
  signal.addEventListener("abort", () => notify(""));

  async function reload() {
    const data = api.readLibrary ? await api.readLibrary(owner) : { files:await api.listLibrary(owner) };
    if (signal.aborted) return;
    const previous = state.index?.active.get(state.folder);
    state.index = indexLibrary(data);
    const current = previous && state.index.byKey.get(keyOf(previous));
    state.folder = current && !current.trashedAt ? current.path : availableFolder(state.index, state.folder);
    if (canEdit) syncBoard?.(state.index,originalBoardId);
    render();
  }

  function location() { return { view:state.view,folder:state.folder,keyword:state.keyword }; }
  function navigate(folder,view = "files",fromHistory,keyword = "") {
    if (!fromHistory) { back.push(location()); forward.length = 0; }
    state.view = view;
    state.keyword = keyword;
    state.folder = availableFolder(state.index,folder);
    render();
    root.scrollTop = 0;
  }
  function step(source, target) {
    if (!source.length) return;
    const next = source.pop();
    target.push(location());
    navigate(next.folder,next.view,true,next.keyword);
  }

  function preview(item) {
    return dialog(titleOf(item),({content,add}) => {
      const pane = node("div","lib-preview","読み込み中…");
      content.append(pane);
      add("閉じる");
      if (!item.trashedAt) add("開く",true,"primary");
      requestAnimationFrame(async () => {
        if (!pane.isConnected) return;
        try { pane.replaceChildren(await renderPreview(item,pane)); }
        catch { pane.textContent = "プレビューを表示できません"; }
      });
    },"lib-large").then(open => { if (open) execute("open",[item]); });
  }

  function settings() {
    const apply = patch => () => { Object.assign(state,patch); render(); };
    const choice = (label,when,patch) => [label,when ? "check" : "blank",apply(patch)];
    const rows = [
      choice("サムネイル",state.layout === "grid",{layout:"grid"}),
      choice("リスト",state.layout === "list",{layout:"list"}),null,
      ...[["small","小"],["medium","中"],["large","大"]].map(([size,label]) =>
        choice("サムネイル　" + label,state.size === size && state.layout === "grid",{size,layout:"grid"}))
    ];
    if (["files","favorites"].includes(state.view)) rows.push(null,
      ...[["name","名前順"],["lastUpdated","更新日時順"],["createdAt","作成日時順"]].map(([sort,label]) =>
        choice(label,state.sort === sort,{sort,ascending:sort === "name"})),null,
      choice("昇順",state.ascending,{ascending:true}),choice("降順",!state.ascending,{ascending:false}));
    popup.show(tools,rows);
  }
  function newRows() {
    return [["新しいファイル","note_add",() => execute("file")],
      ["新しいフォルダー","folder-plus",() => execute("mkdir"),"Ctrl+Shift+N"]];
  }
  function showBlank(point) {
    const rows = canEdit && state.view === "files" ? [...newRows(),null,
      ["貼り付け","clipboard",model.hasClipboard() ? () => execute("paste") : null,"Ctrl+V"]] : [];
    if (results.querySelector(".lib-item")) rows.push(["すべて選択","check_box",input.selectAll,"Ctrl+A"]);
    if (model.canUndo()) rows.push(["元に戻す","undo",() => execute("undo"),"Ctrl+Z"]);
    popup.show(null,rows,point);
  }
  function showActions(anchor,items,point) {
    const single = items.length === 1;
    const item = items[0];
    const row = (label,symbol,cmd,key,style) => [label,symbol,() => execute(cmd,items),key,style];
    const rows = [];
    if (state.view === "trash") {
      if (single && item.fileId) rows.push(row("プレビュー","eye","preview","Space"));
      rows.push(row("復元","undo","restore"),row("完全に削除","delete","delete","","danger"));
    } else {
      if (single) {
        rows.push(row("開く",item.folderId ? "folder_open" : "note_add","open","Enter"));
        if (item.fileId) rows.push(row("プレビュー","eye","preview","Space"));
      }
      if (canEdit) {
        if (single) rows.push(null);
        rows.push(row("コピーを作成","files","duplicate","Ctrl+D"), row("他のクラスへコピー","group","transfer"),
          row("移動","folder_open","move"));
        if (single) rows.push(row("名前を変更","edit","rename","F2"));
        rows.push(null,row("コピー","copy","copy","Ctrl+C"),row("切り取り","scissors","cut","Ctrl+X"));
        if (single && item.folderId && model.hasClipboard()) rows.push(["ここに貼り付け","clipboard",() => execute("paste",[],item.path)]);
        rows.push(null,row(items.every(i=>i.favorite) ? "お気に入りから外す" : "お気に入りに追加","star","favorite"),
          row(items.every(i=>i.pinned) ? "固定を解除" : "先頭に固定","pin","pinned"));
        if (items.every(i => i.folderId)) rows.push(["フォルダーの色","palette",() => {
          popup.show(anchor,colors.map(([label,color]) => [label,"folder_open",() => execute("color",items,color)]),point);
          document.querySelectorAll(".lib-menu .app-icon").forEach((svg,i) => { svg.style.color = colors[i][1] || ""; });
        }]);
      }
    }
    if (single) rows.push(row("ファイル情報","info","info"));
    if (canEdit && state.view !== "trash") rows.push(null,
      items.some(i => i.distributionId) ? ["配布ファイルは削除不可","lock"] : row("ゴミ箱に移動","delete","trash","Delete","danger"));
    popup.show(anchor,rows,point);
  }

  function selectedChanged(items) {
    selection.replaceChildren();
    selection.hidden = !items.length;
    if (!items.length) return;
    const more = button("操作",() => showActions(more,items),"lib-action","more");
    selection.append(iconButton("選択解除",input.clear,"close"),node("span","",items.length+"件選択中"),more);
    replaceMaterialIcons(selection);
  }
  function makeCard(item) {
    const dir = !!item.folderId;
    const title = titleOf(item);
    const card = node("div","lib-item " + (dir ? "lib-folder" : "lib-card lib-file"));
    card.dataset.key = keyOf(item);
    card.draggable = canEdit && !item.trashedAt;
    if (dir && card.draggable) card.dataset.dropPath = item.path;
    card.classList.toggle("is-cut", !!model.isCut(item));
    const main = node("button","lib-open");
    main.type = "button";
    main.title = title;
    main.setAttribute("aria-label",title);
    const caption = node("div","lib-caption");
    const label = node("strong","",title);
    if (item.favorite) label.prepend(icon("star"));
    if (item.pinned) label.prepend(icon("pin"));
    caption.append(label);
    if (dir) {
      const folder = icon("folder-solid");
      if (colors.some(([,color]) => color && color === item.color)) folder.style.color = item.color;
      main.append(folder);
      if (!item.trashedAt) caption.append(node("time","",(state.index.counts.get(item.path) || 0)+"件"));
    } else {
      const cover = node("div","lib-preview","読み込み中…");
      cover.setAttribute("aria-hidden","true");
      main.append(cover);
      previews.add(cover,item);
    }
    const date = item.trashedAt || (state.view === "recent" ? item.lastOpenedAt : item.lastUpdated);
    if (date && (!dir || item.trashedAt || state.layout === "list")) caption.append(node("time","",time(date)));
    if ((state.view !== "files" || state.keyword) && parentOf(item)) {
      const loc = node("small","",parentOf(item).replaceAll("/", " › "));
      loc.prepend(icon("folder_open"));
      caption.append(loc);
    }
    if (item.distributionId) caption.append(node("small","","配布ファイル"));
    main.append(caption);
    const more = iconButton(title + "の操作",() => {},"more","lib-more");
    more.setAttribute("aria-haspopup","menu");
    card.append(main, more);
    return card;
  }
  function breadcrumb() {
    const prev = iconButton("戻る",() => step(back,forward),"arrow_back");
    const next = iconButton("進む",() => step(forward,back),"arrow_forward");
    prev.disabled = !back.length;
    next.disabled = !forward.length;
    path.replaceChildren(prev,next);
    const crumb = (text,dir) => {
      const link = button(text,() => navigate(dir),"lib-crumb");
      link.dataset.dropPath = dir;
      path.append(icon("chevron_right"), link);
    };
    crumb("クラス直下","");
    let dir = "";
    if (state.folder) for (const part of state.folder.split("/")) {
      dir = dir ? dir + "/" + part : part;
      crumb(part,dir);
    }
    if (state.view !== "files") path.append(icon("chevron_right"),node("strong","",views.find(([id]) => id === state.view)[1]));
  }
  function render() {
    if (signal.aborted) return;
    popup.hide();
    previews.reset(true);
    const { folder,sort,ascending,size,layout,view,keyword } = state;
    remember(key,{folder:view === "files" ? folder : preference(key).folder,sort,ascending,size,layout});
    results.dataset.layout = layout;
    results.dataset.size = size;
    if (search.value.trim() !== keyword) search.value = keyword;
    create.hidden = view !== "files";
    for (const tab of viewControls) tab.setAttribute("aria-pressed",String(tab.dataset.view === view));
    breadcrumb();
    results.replaceChildren();
    input.clear();
    if (view === "trash") results.append(node("p","lib-warning","ゴミ箱に移動してから30日後に完全に削除されます。"));
    const list = visibleItems(state.index,state);
    for (const [folderGroup,caption] of [[true,"フォルダー"],[false,"ファイル"]]) {
      const rows = list.filter(item => !!item.folderId === folderGroup);
      if (!rows.length) continue;
      const grid = node("div","lib-grid");
      for (const item of rows) grid.append(makeCard(item));
      results.append(node("h3","",caption), grid);
    }
    if (!list.length) results.append(node("p","lib-message",keyword ? "該当するファイルがありません。" :
      ({files:"ファイルはまだありません。",favorites:"お気に入りはまだありません。",recent:"最近使用したファイルはありません。",trash:"ゴミ箱は空です。"})[view]));
    replaceMaterialIcons(results);
    replaceMaterialIcons(path);
  }

  await reload();
  if (signal.aborted) return;
  controls.replaceChildren(search,tools);
  if (canEdit) controls.append(create);
  panel.querySelector(".lib-results")?.remove();
  panel.append(toolbar,path,selection,results);
  replaceMaterialIcons(panel);
  replaceMaterialIcons(controls);
}
