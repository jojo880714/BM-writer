// ============================================================================
// 📚 書庫模組 (MVP 2026-07-17)
// 一本書＝一筆可重複選用的資料：books/{bookId} + materials 子集合 + fulltext 子集合
//
// 設計要點：
// - 素材「顆粒化」：每顆素材一個 doc，必帶出處（sourceLocation），是引用回指的地基
// - 權限（單一種）：全團隊共用書庫，登入即可讀寫（見 firestore.rules books 段）
// - 全文冷凍：fulltext 子集合只做封存備份，生成流程「永遠不讀」，只讀策展後的 materials
// ============================================================================
import { db } from './firebase';
import {
  collection, doc, setDoc, deleteDoc, getDocs, onSnapshot, writeBatch, query, orderBy
} from 'firebase/firestore';

// ── 型別 ────────────────────────────────────────────────────────────────────

export type MaterialType = 'quote' | 'summary' | 'excerpt' | 'keypoint' | 'blurb' | 'fact';

export const MATERIAL_TYPES: { id: MaterialType; name: string; hint: string }[] = [
  { id: 'quote',    name: '金句',     hint: '書中原文金句，一句一顆' },
  { id: 'summary',  name: '章節摘要', hint: '某一章的重點整理' },
  { id: 'excerpt',  name: '書摘段落', hint: '書中一段原文' },
  { id: 'keypoint', name: '核心重點', hint: '這本書的關鍵論點/方法' },
  { id: 'blurb',    name: '書訊文案', hint: '出版社書訊、書封/書腰文案' },
  { id: 'fact',     name: '事實數據', hint: '書中提到的數據、案例事實' },
];

export interface BookMaterial {
  id: string;
  type: MaterialType;
  text: string;
  sourceLocation: string;   // 出處：第幾章 / 頁碼，可查證的地基
  verified: boolean;        // 人工確認過才預設進「可用」池
  createdBy: string;
  createdAt: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  publisher?: string;
  summary?: string;         // 一句話定位/簡介（策展欄位，會餵給生成）
  targetReader?: string;    // 目標讀者（策展欄位，會餵給生成）
  status: 'draft' | 'ready';
  hasFullText: boolean;         // 是否已封存全文（冷凍，不進生成）
  fullTextConfirmed: boolean;   // 入庫前已勾「確認有權存放此全文」
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

// ── Books CRUD ──────────────────────────────────────────────────────────────

export const subscribeBooks = (cb: (books: Book[]) => void) =>
  onSnapshot(query(collection(db, 'books'), orderBy('updatedAt', 'desc')), snap => {
    cb(snap.docs.map(d => ({ ...(d.data() as Omit<Book, 'id'>), id: d.id })));
  });

export const saveBook = async (book: Book) => {
  await setDoc(doc(db, 'books', book.id), { ...book, updatedAt: Date.now() });
};

export const deleteBook = async (bookId: string) => {
  // 先清子集合（Firestore 刪父 doc 不會連帶刪子集合），再刪本體
  const subs = ['materials', 'fulltext'];
  for (const sub of subs) {
    const snap = await getDocs(collection(db, 'books', bookId, sub));
    if (snap.empty) continue;
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
  await deleteDoc(doc(db, 'books', bookId));
};

// ── Materials CRUD ──────────────────────────────────────────────────────────

export const subscribeMaterials = (bookId: string, cb: (mats: BookMaterial[]) => void) =>
  onSnapshot(query(collection(db, 'books', bookId, 'materials'), orderBy('createdAt', 'asc')), snap => {
    cb(snap.docs.map(d => ({ ...(d.data() as Omit<BookMaterial, 'id'>), id: d.id })));
  });

export const fetchMaterials = async (bookId: string): Promise<BookMaterial[]> => {
  const snap = await getDocs(query(collection(db, 'books', bookId, 'materials'), orderBy('createdAt', 'asc')));
  return snap.docs.map(d => ({ ...(d.data() as Omit<BookMaterial, 'id'>), id: d.id }));
};

export const saveMaterial = async (bookId: string, mat: BookMaterial) => {
  await setDoc(doc(db, 'books', bookId, 'materials', mat.id), mat);
  await setDoc(doc(db, 'books', bookId), { updatedAt: Date.now() }, { merge: true });
};

export const deleteMaterial = async (bookId: string, matId: string) => {
  await deleteDoc(doc(db, 'books', bookId, 'materials', matId));
};

// ── 全文冷凍（封存備份，生成永遠不讀）────────────────────────────────────────
// Firestore 單 doc 上限 1MB，全文切塊存 fulltext 子集合（每塊約 15 萬字元內）。

const FULLTEXT_CHUNK_SIZE = 150000;

export const saveFullText = async (bookId: string, fullText: string) => {
  // 覆蓋式寫入：先刪舊塊再寫新塊
  const old = await getDocs(collection(db, 'books', bookId, 'fulltext'));
  if (!old.empty) {
    const batch = writeBatch(db);
    old.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
  const batch = writeBatch(db);
  for (let i = 0, order = 0; i < fullText.length; i += FULLTEXT_CHUNK_SIZE, order++) {
    const chunkId = 'chunk-' + String(order).padStart(4, '0');
    batch.set(doc(db, 'books', bookId, 'fulltext', chunkId), {
      order, text: fullText.substring(i, i + FULLTEXT_CHUNK_SIZE)
    });
  }
  batch.set(doc(db, 'books', bookId), { hasFullText: true, updatedAt: Date.now() }, { merge: true });
  await batch.commit();
};

export const fetchFullText = async (bookId: string): Promise<string> => {
  const snap = await getDocs(query(collection(db, 'books', bookId, 'fulltext'), orderBy('order', 'asc')));
  return snap.docs.map(d => (d.data() as { text: string }).text).join('');
};
