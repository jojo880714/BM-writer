// ============================================================================
// 📚 書庫分頁 (MVP 2026-07-17)
// 一次建檔、重複使用：書籍基本資料 + 素材顆粒（帶出處）+ 全文冷凍封存
// ============================================================================
import React, { useState, useEffect } from 'react';
import {
  BookOpen, Plus, Trash2, Loader2, Check, X, Archive, ShieldCheck, MapPin
} from 'lucide-react';
import {
  Book, BookMaterial, MaterialType, MATERIAL_TYPES,
  subscribeBooks, saveBook, deleteBook,
  subscribeMaterials, saveMaterial, deleteMaterial,
  saveFullText,
} from './books';

interface Props {
  uid: string;
  showToast: (msg: string) => void;
}

const emptyBook = (uid: string): Book => ({
  id: Date.now().toString(),
  title: '', author: '', publisher: '', summary: '', targetReader: '',
  status: 'draft', hasFullText: false, fullTextConfirmed: false,
  createdBy: uid, createdAt: Date.now(), updatedAt: Date.now(),
});

export default function BookLibrary({ uid, showToast }: Props) {
  const [books, setBooks] = useState<Book[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Book | null>(null);
  const [materials, setMaterials] = useState<BookMaterial[]>([]);
  const [saving, setSaving] = useState(false);

  // 新素材表單
  const [matType, setMatType] = useState<MaterialType>('quote');
  const [matText, setMatText] = useState('');
  const [matSource, setMatSource] = useState('');

  // 全文冷凍
  const [fullTextInput, setFullTextInput] = useState('');
  const [copyrightOk, setCopyrightOk] = useState(false);
  const [savingFullText, setSavingFullText] = useState(false);

  useEffect(() => subscribeBooks(setBooks), []);

  useEffect(() => {
    if (!selectedId) { setMaterials([]); return; }
    return subscribeMaterials(selectedId, setMaterials);
  }, [selectedId]);

  const selectBook = (b: Book) => {
    setSelectedId(b.id);
    setDraft({ ...b });
    setFullTextInput('');
    setCopyrightOk(false);
  };

  const handleNewBook = () => {
    const b = emptyBook(uid);
    setSelectedId(b.id);
    setDraft(b);
    setFullTextInput('');
    setCopyrightOk(false);
  };

  const handleSaveBook = async () => {
    if (!draft) return;
    if (!draft.title.trim()) { showToast('請填寫書名'); return; }
    setSaving(true);
    try {
      await saveBook({ ...draft, title: draft.title.trim(), author: draft.author.trim() });
      showToast('書籍已儲存');
    } catch (e: any) {
      showToast(`儲存失敗：${e.message}`);
    } finally { setSaving(false); }
  };

  const handleDeleteBook = async (b: Book) => {
    if (!window.confirm(`確定刪除《${b.title}》？素材與封存全文會一併刪除，無法復原。`)) return;
    try {
      await deleteBook(b.id);
      if (selectedId === b.id) { setSelectedId(null); setDraft(null); }
      showToast('已刪除書籍');
    } catch (e: any) { showToast(`刪除失敗：${e.message}`); }
  };

  const handleAddMaterial = async () => {
    if (!selectedId || !draft) return;
    if (!matText.trim()) { showToast('請填寫素材內容'); return; }
    if (!matSource.trim()) { showToast('素材必須帶出處（第幾章／頁碼），這是之後可查證的地基'); return; }
    // 書還沒存過就先存，確保子集合有父可掛；書名沒填先擋（否則清單上看不到這本書）
    if (!books.find(b => b.id === selectedId)) {
      if (!draft.title.trim()) { showToast('請先填寫書名並儲存書籍，再入庫素材'); return; }
      await handleSaveBook();
    }
    try {
      await saveMaterial(selectedId, {
        id: Date.now().toString(),
        type: matType, text: matText.trim(), sourceLocation: matSource.trim(),
        verified: true,  // 手動入庫視為已人工確認
        createdBy: uid, createdAt: Date.now(),
      });
      setMatText(''); setMatSource('');
      showToast('素材已入庫');
    } catch (e: any) { showToast(`入庫失敗：${e.message}`); }
  };

  const handleToggleVerified = async (m: BookMaterial) => {
    if (!selectedId) return;
    try { await saveMaterial(selectedId, { ...m, verified: !m.verified }); }
    catch (e: any) { showToast(`更新失敗：${e.message}`); }
  };

  const handleDeleteMaterial = async (m: BookMaterial) => {
    if (!selectedId) return;
    try { await deleteMaterial(selectedId, m.id); showToast('已刪除素材'); }
    catch (e: any) { showToast(`刪除失敗：${e.message}`); }
  };

  const handleSaveFullText = async () => {
    if (!selectedId || !draft) return;
    if (!fullTextInput.trim()) { showToast('請先貼上全文內容'); return; }
    if (!copyrightOk) { showToast('請先勾選「確認有權存放此全文」'); return; }
    setSavingFullText(true);
    try {
      if (!books.find(b => b.id === selectedId)) await handleSaveBook();
      await saveFullText(selectedId, fullTextInput);
      await saveBook({ ...draft, hasFullText: true, fullTextConfirmed: true });
      setDraft(d => d ? { ...d, hasFullText: true, fullTextConfirmed: true } : d);
      setFullTextInput('');
      showToast('全文已封存（僅備份用，AI 生成不會讀取全文）');
    } catch (e: any) {
      showToast(`封存失敗：${e.message}`);
    } finally { setSavingFullText(false); }
  };

  const typeName = (t: MaterialType) => MATERIAL_TYPES.find(x => x.id === t)?.name || t;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

      {/* 左：書籍清單 */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3 h-fit">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-amber-500" /> 共用書庫
          </h2>
          <button onClick={handleNewBook}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors">
            <Plus className="w-3.5 h-3.5" /> 新增書籍
          </button>
        </div>
        <p className="text-[11px] text-slate-400 dark:text-slate-500">全團隊共用：每位登入成員都能新增與編輯。一本書建檔一次，生成時直接選用。</p>
        <div className="flex flex-col gap-1.5 max-h-[60vh] overflow-y-auto">
          {books.length === 0 && (
            <div className="text-sm text-slate-400 dark:text-slate-500 text-center py-8">還沒有書，按「新增書籍」開始建檔</div>
          )}
          {books.map(b => (
            <div key={b.id}
              onClick={() => selectBook(b)}
              className={`group flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer border transition-colors ${
                selectedId === b.id
                  ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700'
                  : 'bg-slate-50 dark:bg-slate-800/50 border-transparent hover:border-slate-300 dark:hover:border-slate-700'
              }`}>
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">{b.title || '（未命名）'}</div>
                <div className="text-[11px] text-slate-400 flex items-center gap-2">
                  <span>{b.author || '—'}</span>
                  {b.status === 'ready'
                    ? <span className="text-emerald-500 flex items-center gap-0.5"><Check className="w-3 h-3" />可用</span>
                    : <span className="text-slate-400">草稿</span>}
                  {b.hasFullText && <span className="text-slate-400 flex items-center gap-0.5"><Archive className="w-3 h-3" />全文</span>}
                </div>
              </div>
              <button onClick={e => { e.stopPropagation(); handleDeleteBook(b); }}
                className="opacity-0 group-hover:opacity-100 p-1.5 text-slate-400 hover:text-red-500 transition-all" title="刪除書籍">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* 右：書籍編輯器（跨兩欄） */}
      <div className="lg:col-span-2 flex flex-col gap-4">
        {!draft ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center text-slate-400 dark:text-slate-500">
            <BookOpen className="w-10 h-10 mx-auto mb-3 opacity-30" />
            從左側選一本書編輯，或新增書籍
          </div>
        ) : (
          <>
            {/* 基本資料 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-slate-800 dark:text-slate-100">書籍資料</h3>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 cursor-pointer">
                    <input type="checkbox" checked={draft.status === 'ready'}
                      onChange={e => setDraft({ ...draft, status: e.target.checked ? 'ready' : 'draft' })}
                      className="rounded" />
                    標記為「可用」（生成器選書清單優先顯示）
                  </label>
                  <button onClick={handleSaveBook} disabled={saving}
                    className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg transition-colors">
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} 儲存
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })}
                  placeholder="書名（必填）" className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400" />
                <input value={draft.author} onChange={e => setDraft({ ...draft, author: e.target.value })}
                  placeholder="作者" className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400" />
                <input value={draft.publisher || ''} onChange={e => setDraft({ ...draft, publisher: e.target.value })}
                  placeholder="出版社" className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400" />
              </div>
              <textarea value={draft.summary || ''} onChange={e => setDraft({ ...draft, summary: e.target.value })}
                placeholder="一句話定位／簡介（會餵給 AI 當背景，例：段永平首度授權繁體版，談投資與人生的大道至簡）"
                rows={2} className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400 resize-none" />
              <input value={draft.targetReader || ''} onChange={e => setDraft({ ...draft, targetReader: e.target.value })}
                placeholder="目標讀者（會餵給 AI 當背景，例：30–45 歲、開始理財但常追高殺低的上班族）"
                className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400" />
            </div>

            {/* 素材顆粒 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col gap-3">
              <h3 className="font-bold text-slate-800 dark:text-slate-100">素材庫 <span className="text-xs font-normal text-slate-400">（{materials.length} 顆）AI 只根據這些素材生成，每顆必帶出處</span></h3>

              {/* 新增素材 */}
              <div className="flex flex-col gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                <div className="flex flex-wrap gap-2">
                  {MATERIAL_TYPES.map(t => (
                    <button key={t.id} onClick={() => setMatType(t.id)} title={t.hint}
                      className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
                        matType === t.id
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                      }`}>{t.name}</button>
                  ))}
                </div>
                <textarea value={matText} onChange={e => setMatText(e.target.value)}
                  placeholder="素材內容（一顆一個重點：一句金句／一段摘要／一個數據）"
                  rows={3} className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-400 resize-none" />
                <div className="flex gap-2">
                  <div className="flex-1 flex items-center gap-1.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input value={matSource} onChange={e => setMatSource(e.target.value)}
                      placeholder="出處（必填）：第 3 章 / p.42"
                      className="flex-1 py-2 text-sm bg-transparent outline-none" />
                  </div>
                  <button onClick={handleAddMaterial}
                    className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors">
                    <Plus className="w-4 h-4" /> 入庫
                  </button>
                </div>
              </div>

              {/* 素材列表 */}
              <div className="flex flex-col gap-2 max-h-[40vh] overflow-y-auto">
                {materials.map(m => (
                  <div key={m.id} className="group flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="flex flex-col items-center gap-1 shrink-0 pt-0.5">
                      <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">{typeName(m.type)}</span>
                      <button onClick={() => handleToggleVerified(m)}
                        title={m.verified ? '已驗證（生成時預設可用），點擊取消' : '未驗證（生成時預設不用），點擊標記已驗證'}
                        className={`flex items-center gap-0.5 text-[10px] ${m.verified ? 'text-emerald-500' : 'text-slate-400'}`}>
                        <ShieldCheck className="w-3 h-3" />{m.verified ? '已驗證' : '未驗證'}
                      </button>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{m.text}</p>
                      <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1"><MapPin className="w-3 h-3" />{m.sourceLocation}</p>
                    </div>
                    <button onClick={() => handleDeleteMaterial(m)}
                      className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-500 transition-all shrink-0">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* 全文冷凍封存 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col gap-3">
              <h3 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <Archive className="w-4 h-4 text-slate-400" /> 全文封存
                {draft.hasFullText && <span className="text-xs font-normal text-emerald-500">已封存</span>}
              </h3>
              <p className="text-xs text-slate-400 dark:text-slate-500 leading-relaxed">
                受版權保護的全文只做<b>封存備份</b>（之後解析成素材的原料）。<b>AI 生成永遠不會讀取全文</b>，只讀上方策展過的素材。
              </p>
              <textarea value={fullTextInput} onChange={e => setFullTextInput(e.target.value)}
                placeholder={draft.hasFullText ? '已有封存全文。再次貼上並儲存會整份覆蓋。' : '貼上全文內容…'}
                rows={4} className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 outline-none focus:border-indigo-400 resize-y" />
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 cursor-pointer">
                  <input type="checkbox" checked={copyrightOk} onChange={e => setCopyrightOk(e.target.checked)} className="rounded" />
                  我確認我方有權存放此全文（自家出版或已取得授權）
                </label>
                <button onClick={handleSaveFullText} disabled={savingFullText || !fullTextInput.trim() || !copyrightOk}
                  className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-slate-700 hover:bg-slate-800 disabled:opacity-40 text-white rounded-lg transition-colors">
                  {savingFullText ? <Loader2 className="w-4 h-4 animate-spin" /> : <Archive className="w-4 h-4" />} 封存全文
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
