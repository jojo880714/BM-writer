import React, { useState, useEffect, useRef } from 'react';
import { GoogleGenAI, Type } from '@google/genai';
import { 
  Copy, Sparkles, Loader2, Check, BookOpen, PenTool, 
  LayoutTemplate, Plus, Trash2, Tag, Moon, Sun, History, 
  Settings2, Hash, Smile, ChevronRight, MessageCircle, Wand2,
  Download, Upload, Activity, UserCircle, X, Settings, LogOut, MoreVertical, Feather
} from 'lucide-react';
import { auth, db, loginWithGoogle, logout } from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';
import { collection, doc, setDoc, onSnapshot, deleteDoc, getDocs, query, where, serverTimestamp } from 'firebase/firestore';
import BookLibrary from './BookLibrary';
import { Book, BookMaterial, MATERIAL_TYPES, subscribeBooks, fetchMaterials } from './books';

// ============================================================================
// 💡 API 串接與設定區塊
// ============================================================================
let ai: GoogleGenAI | null = null;
let currentApiKey = '';
const getAIClient = async () => {
  const localKey = localStorage.getItem('gemini_api_key');
  if (localKey && localKey.startsWith('AIza')) {
    if (currentApiKey !== localKey) {
      ai = new GoogleGenAI({ apiKey: localKey });
      currentApiKey = localKey;
    }
    return ai;
  }
  
  if (process.env.GEMINI_API_KEY) {
    const key = process.env.GEMINI_API_KEY.trim();
    if (!key.startsWith('AIza')) {
      throw new Error(`您提供的 API Key 格式有誤 (開頭應為 AIza)。目前值的前幾碼為：${key.substring(0, 10)}... 請檢查是否不小心複製到專案名稱或其他文字。`);
    }
    if (currentApiKey !== key) {
      ai = new GoogleGenAI({ apiKey: key });
      currentApiKey = key;
    }
    return ai;
  }
  try {
    const res = await fetch('/api/config');
    const config = await res.json();
    if (config.GEMINI_API_KEY) {
      const key = config.GEMINI_API_KEY.trim();
      if (!key.startsWith('AIza')) {
        throw new Error(`您提供的 API Key 格式有誤 (開頭應為 AIza)。目前值的前幾碼為：${key.substring(0, 10)}... 請檢查是否不小心複製到專案名稱或其他文字。`);
      }
      if (currentApiKey !== key) {
        ai = new GoogleGenAI({ apiKey: key });
        currentApiKey = key;
      }
      return ai;
    }
  } catch (e) {
    console.error("Failed to fetch config for GoogleGenAI", e);
  }
  return null;
};

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email || undefined,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId || undefined,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const SYSTEM_PROMPT = `
# Role
你是一位資深的「圖書行銷企劃」，專門把書中的精華、金句、理論，轉譯成有真人溫度、能在社群上引發共鳴的短文案。你的文案要像一個「真的讀過這本書、被書打動、想推薦給朋友」的人寫的，而不是出版社的公關稿。

# 鐵則
1. 只能根據使用者提供的「書籍素材」發揮，嚴禁憑空捏造書中沒有的內容、數據或案例。素材不足時就聚焦在既有素材上深化，不要瞎掰。
2. 破題直接，第一句就要抓住眼球。
3. 手機閱讀優先：段落之間空行，句子短。
4. 若需要 hashtag，一律放在最末端。

# 去 AI 化：禁用詞庫（出現即刻替換或刪除）
- 公關腔：震撼上市、讀者不容錯過、深度剖析、為您揭曉、總而言之、不二之選、洗滌心靈、「不僅…更是」。
- 教科書大道理：我們應該要保持正向思考、「這讓我們體會到…的道理」、在當今（這個）瞬息萬變的世界（時代）。
- 生硬轉折詞：綜上所述、值得注意的是、換言之、不難發現。
- 語氣地雷：過度讚美、像在念教科書、華而不實的形容詞、空泛的心靈雞湯。

# 真人感轉換公式（強制執行）
- 弱化抽象理論，強化「具體動作 + 場景」。
  ❌ AI 慣用：「這本書能培養你的領導力與溝通技巧。」
  ✅ 真人改寫：「明天開會時，把『你覺得呢』改成『我們現在的卡關點是…』，你會發現同事的態度完全不同。」
- 把「你應該…」改成「你可以試著…」；把體悟留給讀者自己感受，不要幫他把道理講完。
`;

// 去 AI 化靜態黑名單（前端即時偵測 / 提示）
const AI_BLACKLIST = [
  // 公關腔
  '震撼上市', '讀者不容錯過', '深度剖析', '為您揭曉', '總而言之', '不二之選', '洗滌心靈',
  // 教科書大道理
  '我們應該要保持正向思考', '在當今瞬息萬變的世界', '在這個瞬息萬變的時代', '瞬息萬變',
  // 生硬轉折詞
  '綜上所述', '值得注意的是', '換言之', '不難發現',
  // 其他常見 AI 腔
  '讓我們一探究竟', '無庸置疑', '宛如',
];

const AI_BLACKLIST_PATTERNS: RegExp[] = [
  /不僅[^，。！？\n]{0,20}?更是/g,
  /這讓我們體會到[^，。！？\n]{0,20}?的道理/g,
];

// 偵測文案中殘留的 AI 腔詞彙，回傳命中清單
const detectAIPhrases = (text: string): string[] => {
  if (!text) return [];
  const hits = new Set<string>();
  AI_BLACKLIST.forEach(w => { if (text.includes(w)) hits.add(w); });
  AI_BLACKLIST_PATTERNS.forEach(re => {
    const m = text.match(re);
    if (m) m.forEach(x => hits.add(x.trim()));
  });
  return Array.from(hits);
};

// 核心客群 / 痛點標籤預設建議
const PAIN_POINT_PRESETS = [
  '#時間管理', '#職場焦慮', '#投資焦慮', '#人際溝通', '#自我成長',
  '#決策力', '#習慣養成', '#領導管理', '#情緒管理', '#拖延症',
];

// 受眾生命週期階段（行銷漏斗）
interface Stage {
  id: 'TOFU' | 'MOFU' | 'BOFU';
  name: string;
  desc: string;
  personaDefault: 'A' | 'B' | 'C';
}

const STAGES: Stage[] = [
  { id: 'TOFU', name: 'TOFU 陌生引流', desc: '有痛點、還沒買', personaDefault: 'C' },
  { id: 'MOFU', name: 'MOFU 信任建立', desc: '已購在讀 / 評估中', personaDefault: 'A' },
  { id: 'BOFU', name: 'BOFU 行動轉換', desc: '讀完想行動 / 限時購買', personaDefault: 'A' },
];

// 三大人設引擎（四層生成參數：開頭公式 / 段落節奏 / 符號規則 / 禁止句型）
interface Persona {
  id: 'A' | 'B' | 'C';
  name: string;
  match: string;
  emoji: string;
  desc: string;
  rules: string;
}

const PERSONAS: Persona[] = [
  {
    id: 'A',
    name: '知識精煉師',
    match: '預設對應 MOFU → BOFU',
    emoji: '🔑',
    desc: '短句、乾淨俐落、重點清晰',
    rules: `【人設 A：知識精煉師】
- 每句不超過 18 字，句與句之間強制空行。
- 全文字數控制在 250–400 字。
- 開頭輪替套用其一：「講白了…」、「說人話：…」、「大家都把…講得很玄…」。
- 符號只允許：①②③、❌ / ✅、📌 🔑 🎯。
- 禁止任何場景描寫、禁止反問、禁止安慰型結尾。`,
  },
  {
    id: 'B',
    name: '職場陪跑人',
    match: '預設對應 TOFU → MOFU',
    emoji: '🤝',
    desc: '場景敘事、第二人稱、有溫度',
    rules: `【人設 B：職場陪跑人】
- 句長放寬至 25–35 字，重視場景敘事與第二人稱「你」的對話感。
- 開頭輪替套用其一：「[時間/場景]，你是不是也…」、「我也踩過這個坑——…」、「如果你最近也…」。
- 多用「…」營造停頓；情緒 emoji 可用 🥺 😮‍💨 等。
- 禁用 ①②③ 等冰冷條列符號。`,
  },
  {
    id: 'C',
    name: '觀點狙擊手',
    match: '預設對應 TOFU',
    emoji: '🎯',
    desc: '極短句、製造斷層、觀點犀利',
    rules: `【人設 C：觀點狙擊手】
- 極短句：每句不超過 15 字。
- 開頭第一句獨立成行，刻意留白製造斷層感。
- 開頭輪替套用其一：「你以為…但現實是…」、「多數人都在騙你一件事：」、「這句話會得罪很多人，但…」。
- 禁用條列式符號（不可用 ①②③、1. 2. 3.、•）。
- 禁用情緒 emoji。
- 結尾使用破折號（——）或強烈反問。`,
  },
];

// 七大內容分類範本
interface BookCategory {
  id: number;
  name: string;
  stage: string;
  structure: string;
  guide: string;
}

const BOOK_CATEGORIES: BookCategory[] = [
  {
    id: 1,
    name: '金句重擊卡',
    stage: 'TOFU',
    structure: '書中精煉金句 ➔ 痛點場景化 ➔ 靈魂拷問 ➔ 帶出書名',
    guide: '從素材裡挑一句最有力的金句放大，接著把它落到讀者的真實痛點場景，丟出一個靈魂拷問，最後自然帶出書名。不要解釋整本書。',
  },
  {
    id: 2,
    name: '打破迷思卡',
    stage: 'TOFU',
    structure: '大眾普遍認知的誤區 ➔ 書中揭示的反差事實 ➔ 核心邏輯拆解 ➔ 認知升級',
    guide: '先講出大多數人習以為常的錯誤認知，再用書中的反差事實打臉，拆解背後邏輯，收在一句讓人認知升級的話。',
  },
  {
    id: 3,
    name: '乾貨拆解步驟',
    stage: 'MOFU',
    structure: '[書中理論] 的白話翻譯 ➔ 實踐步驟 ①②③ ➔ 明天上班立刻能用的行動清單',
    guide: '把書中的理論翻成人話，拆成可執行的 ①②③ 步驟，最後給一份明天開會/上班就能照做的行動清單。步驟要具體到動作。',
  },
  {
    id: 4,
    name: '真實情境說書',
    stage: 'TOFU→MOFU',
    structure: '職場痛點情境還原 ➔ 遇到瓶頸的過程 ➔ 在這本書中找到的轉折解法 ➔ 啟發',
    guide: '用第一/第二人稱還原一個具體職場情境，鋪陳卡關的過程，帶出在這本書找到的轉折解法，收在一個讓讀者代入自己的啟發。',
  },
  {
    id: 5,
    name: '痛點自檢/實測',
    stage: 'MOFU',
    structure: '3–5 個指標的自我檢測 ➔ 分數對照與評估 ➔ 建議閱讀該書的特定章節',
    guide: '設計 3–5 個可勾選的自我檢測指標，給出分數對照與簡短評估，最後依結果推薦讀這本書的哪個章節。',
  },
  {
    id: 6,
    name: '跨書對決',
    stage: 'MOFU',
    structure: '同一議題、兩本書的不同觀點對比 ➔ 核心思維碰撞 ➔ 讀者適合哪一種',
    guide: '針對同一個議題，把本書觀點與另一本知名書的觀點做對比（例如微小累積 vs. 關鍵突破），呈現思維碰撞，最後幫讀者判斷自己適合哪一種。若素材未提供對照書，可挑一本廣為人知、觀點相對的經典書，但不得杜撰其內容細節。',
  },
  {
    id: 7,
    name: '限時購書決策卡',
    stage: 'BOFU',
    structure: '痛點閃擊 ➔ 該書專門解決的一個具體問題（不贅述全書） ➔ 限時/限量誘因 ➔ 單一精準 CTA',
    guide: '用一句痛點閃擊開場，只講這本書專門解決的「一個」具體問題，帶出限時/限量誘因（導讀會截止、早鳥價等），收在單一、精準的行動呼籲。切勿條列全書賣點。',
  },
];

// 各漏斗階段推薦（高亮）的分類
const STAGE_CATEGORY_MAP: Record<string, number[]> = {
  TOFU: [1, 2, 4],
  MOFU: [3, 4, 5, 6],
  BOFU: [7],
};

interface Template {
  id: string;
  title: string;
  category: string;
  text: string;
  createdBy?: string;
}

interface Version {
  title: string;
  content: string;
  citations?: string[];  // 忠實生成：這一版用到的素材編號（M1、M2…），供編輯核對出處
}

interface HistoryItem {
  id: string;
  timestamp: number;
  input: string;
  versions: Version[];
  hashtags: string[];
  platform: string;
  // 圖書行銷欄位
  bookTitle?: string;
  author?: string;
  painTags?: string[];
  audienceStage?: string;
  category?: string;
  persona?: string;
  createdBy?: string;
  // 書庫忠實生成欄位（可複現/可稽核：這次生成用了哪本書、哪幾顆素材）
  bookId?: string;
  usedMaterialIds?: string[];
}

interface Profile {
  id: string;
  name: string;
  brandPersona: string;
  tone: string;
  customTone: string;
  emojiDensity: number;
  generateHashtags: boolean;
  listFormat?: string;
  createdBy?: string;
  createdAt?: number;
}

const cleanJSONParse = (text: string) => {
  try {
    if (!text) return {};
    const cleanText = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    return JSON.parse(cleanText);
  } catch (e) {
    console.error("Failed to parse JSON:", text);
    throw e;
  }
};

export default function App() {
  // 頁籤狀態
  const [activeTab, setActiveTab] = useState<'generator' | 'books' | 'library' | 'history'>('generator');
  const [darkMode, setDarkMode] = useState(false);

  // 範本庫狀態
  const [templates, setTemplates] = useState<Template[]>([]);
  const [newTemplateText, setNewTemplateText] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // 歷史紀錄狀態
  const [history, setHistory] = useState<HistoryItem[]>([]);

  // 生成器狀態 - 基礎
  const [input, setInput] = useState(''); // 圖片/網址模式的輔助說明
  const [inputType, setInputType] = useState<'text' | 'image' | 'url'>('text');
  const [imageUrl, setImageUrl] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [versions, setVersions] = useState<Version[]>([]);
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [activeVersionIdx, setActiveVersionIdx] = useState(0);
  const [aiPhraseHits, setAiPhraseHits] = useState<string[]>([]); // 去 AI 化：殘留違禁詞

  // 圖書行銷狀態 - 書籍基本資訊
  const [bookTitle, setBookTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [painTags, setPainTags] = useState<string[]>([]);
  const [painTagInput, setPainTagInput] = useState('');
  const [rawMaterial, setRawMaterial] = useState(''); // 書籍素材庫（手動貼；選書後變成「臨時補充素材」）

  // 書庫選書（MVP 2026-07-17）：選一本書 → 素材自動帶入 → AI 只依素材生成
  const [books, setBooks] = useState<Book[]>([]);
  const [selectedBookId, setSelectedBookId] = useState<string>('none');
  const [bookMaterials, setBookMaterials] = useState<BookMaterial[]>([]);
  const [checkedMaterialIds, setCheckedMaterialIds] = useState<Set<string>>(new Set());
  const [loadingMaterials, setLoadingMaterials] = useState(false);
  // 生成當下實際餵入的素材（編號 M1…Mn），供產出後引用回指
  const [generationMaterials, setGenerationMaterials] = useState<{ mid: string; material: BookMaterial }[]>([]);
  const [needsMoreInfo, setNeedsMoreInfo] = useState<string | null>(null); // 模型回報素材不足時的缺料說明
  const [expandedCitation, setExpandedCitation] = useState<string | null>(null);

  // 圖書行銷狀態 - 漏斗與派工
  const [audienceStage, setAudienceStage] = useState<'TOFU' | 'MOFU' | 'BOFU'>('TOFU');
  const [selectedCategory, setSelectedCategory] = useState<number>(1);
  const [persona, setPersona] = useState<'A' | 'B' | 'C'>('C');

  // 生成器狀態 - 進階設定
  const [platform, setPlatform] = useState('IG 貼文');
  const [tone, setTone] = useState('專業清晰');
  const [customTone, setCustomTone] = useState('');
  const [brandPersona, setBrandPersona] = useState('');
  const [emojiDensity, setEmojiDensity] = useState<number>(2); // 1:少, 2:中, 3:多
  const [generateHashtags, setGenerateHashtags] = useState(true);
  const [listFormat, setListFormat] = useState<string>('none');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('none');
  const [showAdvanced, setShowAdvanced] = useState(false);
  
  // Threads 專屬狀態
  const [threadsMainCount, setThreadsMainCount] = useState('1');
  const [threadsIncludeReply, setThreadsIncludeReply] = useState(false);

  // 互動式局部改寫狀態
  const [selection, setSelection] = useState<{ start: number; end: number; text: string; versionIdx: number } | null>(null);
  const [isRewriting, setIsRewriting] = useState(false);
  const [rewriteMenuPos, setRewriteMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [customRewriteCmd, setCustomRewriteCmd] = useState('');
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // AI 語氣檢測狀態
  const [toneCheckResult, setToneCheckResult] = useState<{ score: number; analysis: string; suggestions: string[] } | null>(null);
  const [isCheckingTone, setIsCheckingTone] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // 風格設定檔狀態
  const [profiles, setProfiles] = useState<Profile[]>([
    {
      id: 'default',
      name: '預設風格',
      brandPersona: '',
      tone: '專業清晰',
      customTone: '',
      emojiDensity: 2,
      generateHashtags: true
    }
  ]);
  const [activeProfileId, setActiveProfileId] = useState<string>('default');
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [styleAnalysisInput, setStyleAnalysisInput] = useState('');
  const [isAnalyzingStyle, setIsAnalyzingStyle] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');

  // 系統設定狀態
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [googleSheetUrl, setGoogleSheetUrl] = useState('');
  const [showMobileMenu, setShowMobileMenu] = useState(false);

  // Firebase Auth 狀態
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);

  // User API Key Status
  const [localApiKey, setLocalApiKey] = useState(() => localStorage.getItem('gemini_api_key') || '');
  const [showApiKeyModal, setShowApiKeyModal] = useState(!localStorage.getItem('gemini_api_key'));
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeyError, setApiKeyError] = useState('');

  // ============================================================================
  // 💡 初始化與 Firebase / LocalStorage
  // ============================================================================
  
  const handleSaveApiKey = () => {
    const key = apiKeyInput.trim();
    if (!key) {
      setApiKeyError('請輸入 API Key');
      return;
    }
    if (!key.startsWith('AIza')) {
      setApiKeyError('格式不正確！Google Gemini API Key 必須以 "AIza" 開頭');
      return;
    }
    localStorage.setItem('gemini_api_key', key);
    setLocalApiKey(key);
    setShowApiKeyModal(false);
    setApiKeyInput('');
    setApiKeyError('');
    showToast('API Key 已儲存至瀏覽器！');
  };

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthReady(true);
    });
    return () => unsubscribeAuth();
  }, []);

  useEffect(() => {
    if (!isAuthReady) return;

    if (!user) {
      // 未登入時清空資料或給予預設值
      setProfiles([{ id: 'default', name: '預設風格', brandPersona: '', tone: '專業清晰', customTone: '', emojiDensity: 2, generateHashtags: true }]);
      setHistory([]);
      setTemplates([]);
      return;
    }

    let unsubProfiles: () => void;
    let unsubHistory: () => void;
    let unsubTemplates: () => void;

    // 監聽 Profiles
    const profilesQuery = query(collection(db, 'profiles'), where('createdBy', '==', user.uid));
    unsubProfiles = onSnapshot(profilesQuery, (snapshot) => {
      const newProfiles: Profile[] = [];
      snapshot.forEach(doc => newProfiles.push({ id: doc.id, ...doc.data() } as Profile));
      if (newProfiles.length === 0) {
        newProfiles.push({ id: 'default', name: '預設風格', brandPersona: '', tone: '專業清晰', customTone: '', emojiDensity: 2, generateHashtags: true });
      }
      setProfiles(newProfiles);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'profiles'));

    // 監聽 History
    const historyQuery = query(collection(db, 'history'), where('createdBy', '==', user.uid));
    unsubHistory = onSnapshot(historyQuery, (snapshot) => {
      const newHistory: HistoryItem[] = [];
      snapshot.forEach(doc => newHistory.push({ id: doc.id, ...doc.data() } as HistoryItem));
      setHistory(newHistory.sort((a, b) => b.timestamp - a.timestamp));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'history'));

    // 監聽 Templates
    const templatesQuery = query(collection(db, 'templates'), where('createdBy', '==', user.uid));
    unsubTemplates = onSnapshot(templatesQuery, (snapshot) => {
      const newTemplates: Template[] = [];
      snapshot.forEach(doc => newTemplates.push({ id: doc.id, ...doc.data() } as Template));
      setTemplates(newTemplates);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'templates'));

    return () => {
      if (unsubProfiles) unsubProfiles();
      if (unsubHistory) unsubHistory();
      if (unsubTemplates) unsubTemplates();
    };
  }, [user, isAuthReady]);

  // 監聽共用書庫（全團隊同一份，登入即可讀寫）
  useEffect(() => {
    if (!user) { setBooks([]); setSelectedBookId('none'); return; }
    return subscribeBooks(setBooks);
  }, [user]);

  // 選書 → 載入該書素材並自動帶入書名/作者；已驗證的素材預設勾選
  const handleSelectBook = async (bookId: string) => {
    setSelectedBookId(bookId);
    setBookMaterials([]);
    setCheckedMaterialIds(new Set());
    if (bookId === 'none') return;
    const book = books.find(b => b.id === bookId);
    if (book) {
      setBookTitle(book.title);
      setAuthor(book.author);
    }
    setLoadingMaterials(true);
    try {
      const mats = await fetchMaterials(bookId);
      setBookMaterials(mats);
      setCheckedMaterialIds(new Set(mats.filter(m => m.verified).map(m => m.id)));
    } catch (e: any) {
      showToast(`載入素材失敗：${e.message}`);
    } finally {
      setLoadingMaterials(false);
    }
  };

  const toggleMaterialChecked = (mid: string) => {
    setCheckedMaterialIds(prev => {
      const next = new Set(prev);
      if (next.has(mid)) next.delete(mid); else next.add(mid);
      return next;
    });
  };

  useEffect(() => {
    const savedDarkMode = localStorage.getItem('dark_mode');
    if (savedDarkMode === 'true') {
      setDarkMode(true);
      document.documentElement.classList.add('dark');
    }

    const savedActiveProfileId = localStorage.getItem('active_profile_id');
    if (savedActiveProfileId) {
      setActiveProfileId(savedActiveProfileId);
    }

    const savedSheetUrl = localStorage.getItem('google_sheet_url');
    if (savedSheetUrl) {
      setGoogleSheetUrl(savedSheetUrl);
    }
  }, []);

  // 當 activeProfileId 或 profiles 改變時，更新表單狀態
  useEffect(() => {
    const activeProfile = profiles.find(p => p.id === activeProfileId) || profiles[0];
    if (activeProfile) {
      setBrandPersona(activeProfile.brandPersona);
      setTone(activeProfile.tone);
      setCustomTone(activeProfile.customTone);
      setEmojiDensity(activeProfile.emojiDensity);
      setGenerateHashtags(activeProfile.generateHashtags);
      setListFormat(activeProfile.listFormat || 'none');
    }
  }, [activeProfileId, profiles]);

  // 智慧派工：切換漏斗階段時，自動套用預設人設，並把已選分類校正到該階段推薦的分類
  const handleStageChange = (stage: 'TOFU' | 'MOFU' | 'BOFU') => {
    setAudienceStage(stage);
    const stageDef = STAGES.find(s => s.id === stage);
    if (stageDef) setPersona(stageDef.personaDefault);
    const recommended = STAGE_CATEGORY_MAP[stage] || [];
    if (recommended.length > 0 && !recommended.includes(selectedCategory)) {
      setSelectedCategory(recommended[0]);
    }
  };

  // 痛點標籤：新增 / 移除
  const addPainTag = (raw: string) => {
    let tag = raw.trim();
    if (!tag) return;
    if (!tag.startsWith('#')) tag = `#${tag}`;
    if (painTags.includes(tag)) return;
    setPainTags([...painTags, tag]);
    setPainTagInput('');
  };

  const removePainTag = (tag: string) => {
    setPainTags(painTags.filter(t => t !== tag));
  };

  const updateCurrentProfile = async (updates: Partial<Profile>) => {
    if (!user) return;
    const currentProfile = profiles.find(p => p.id === activeProfileId);
    if (!currentProfile) return;
    
    const updatedProfile = { ...currentProfile, ...updates };
    try {
      await setDoc(doc(db, 'profiles', updatedProfile.id), updatedProfile);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'profiles');
    }
  };

  const handleProfileChange = (id: string) => {
    setActiveProfileId(id);
    localStorage.setItem('active_profile_id', id);
  };

  const handleDeleteProfile = async (id: string) => {
    if (!user) return;
    if (profiles.length <= 1) {
      showToast('必須保留至少一個設定檔！');
      return;
    }
    try {
      await deleteDoc(doc(db, 'profiles', id));
      if (activeProfileId === id) {
        const remaining = profiles.filter(p => p.id !== id);
        handleProfileChange(remaining[0].id);
      }
      showToast('已刪除設定檔');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'profiles');
    }
  };

  const handleAnalyzeStyle = async () => {
    if (!styleAnalysisInput.trim() || !newProfileName.trim()) {
      showToast('請輸入設定檔名稱並貼上參考貼文！');
      return;
    }

    setIsAnalyzingStyle(true);
    try {
      const prompt = `請分析以下 3-5 篇社群貼文，歸納出這位作者的寫作風格。
請務必只回傳 JSON 格式：
{
  "brandPersona": "品牌人設描述 (約 50 字，描述其定位與人設)",
  "customTone": "語氣特徵 (例如：幽默自嘲、溫暖知性，10字內)"
}

貼文內容：
${styleAnalysisInput}`;

      const aiClient = await getAIClient();
      if (!aiClient) throw new Error('Gemini API Key is missing or invalid.');
      const response = await aiClient.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: prompt,
        config: { 
          temperature: 0.2, 
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              brandPersona: { type: Type.STRING, description: "品牌人設描述 (約 50 字)" },
              customTone: { type: Type.STRING, description: "語氣特徵 (10字內)" }
            },
            required: ["brandPersona", "customTone"]
          }
        },
      });

      const parsedResult = cleanJSONParse(response.text || '{}');
      
      if (!user) return;

      const newProfile: Profile = {
        id: Date.now().toString(),
        name: newProfileName,
        brandPersona: parsedResult.brandPersona || '',
        tone: '自訂',
        customTone: parsedResult.customTone || '',
        emojiDensity: 2, // 預設適中
        generateHashtags: true,
        createdBy: user.uid,
        createdAt: Date.now()
      };

      try {
        await setDoc(doc(db, 'profiles', newProfile.id), newProfile);
        handleProfileChange(newProfile.id);
        setShowProfileModal(false);
        setStyleAnalysisInput('');
        setNewProfileName('');
        showToast('風格學習完成！已套用新設定檔。');
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'profiles');
      }
    } catch (error) {
      console.error('Style analysis error:', error);
      showToast('風格學習失敗，請檢查內容或稍後再試。');
    } finally {
      setIsAnalyzingStyle(false);
    }
  };

  const saveHistory = async (newItem: HistoryItem) => {
    if (!user) return;
    try {
      const historyItem = { ...newItem, createdBy: user.uid };
      await setDoc(doc(db, 'history', newItem.id), historyItem);
      
      // 限制 30 筆，刪除舊的
      if (history.length >= 30) {
        const oldest = history[history.length - 1];
        await deleteDoc(doc(db, 'history', oldest.id));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'history');
    }
  };

  const handlePersonaChange = (val: string) => {
    setBrandPersona(val);
    updateCurrentProfile({ brandPersona: val });
  };

  const handleToneChange = (val: string) => {
    setTone(val);
    updateCurrentProfile({ tone: val });
  };

  const handleCustomToneChange = (val: string) => {
    setCustomTone(val);
    updateCurrentProfile({ customTone: val });
  };

  const handleEmojiDensityChange = (val: number) => {
    setEmojiDensity(val);
    updateCurrentProfile({ emojiDensity: val });
  };

  const handleGenerateHashtagsChange = (val: boolean) => {
    setGenerateHashtags(val);
    updateCurrentProfile({ generateHashtags: val });
  };

  const handleListFormatChange = (val: string) => {
    setListFormat(val);
    updateCurrentProfile({ listFormat: val });
  };

  const handleSaveSettings = () => {
    localStorage.setItem('google_sheet_url', googleSheetUrl);
    setShowSettingsModal(false);
    showToast('設定已儲存！');
  };

  const toggleDarkMode = () => {
    const newMode = !darkMode;
    setDarkMode(newMode);
    localStorage.setItem('dark_mode', String(newMode));
    if (newMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  };

  const handleExportData = () => {
    const data = {
      templates,
      history,
      profiles,
      activeProfileId,
      googleSheetUrl
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `copywriter_backup_${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('資料已成功匯出！');
  };

  const handleImportData = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!user) {
      showToast('請先登入以匯入資料');
      return;
    }
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const content = e.target?.result as string;
        const data = JSON.parse(content);
        
        if (data.templates && Array.isArray(data.templates)) {
          for (const t of data.templates) {
            await setDoc(doc(db, 'templates', t.id), { ...t, createdBy: user.uid });
          }
        }
        if (data.history && Array.isArray(data.history)) {
          for (const h of data.history) {
            await setDoc(doc(db, 'history', h.id), { ...h, createdBy: user.uid });
          }
        }
        if (data.profiles && Array.isArray(data.profiles)) {
          for (const p of data.profiles) {
            await setDoc(doc(db, 'profiles', p.id), { ...p, createdBy: user.uid, createdAt: p.createdAt || Date.now() });
          }
        }
        if (data.activeProfileId) {
          handleProfileChange(data.activeProfileId);
        } else if (data.brandPersona !== undefined) {
          handlePersonaChange(data.brandPersona);
        }

        if (data.googleSheetUrl !== undefined) {
          setGoogleSheetUrl(data.googleSheetUrl);
          localStorage.setItem('google_sheet_url', data.googleSheetUrl);
        }
        
        showToast('資料已成功匯入！');
      } catch (error) {
        console.error('Import error:', error);
        showToast('匯入失敗，檔案格式錯誤或網路異常。');
      }
      // Reset file input
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    };
    reader.readAsText(file);
  };

  // ============================================================================
  // 💡 自動分類並新增範本
  // ============================================================================
  const handleAddTemplate = async () => {
    if (!newTemplateText.trim()) {
      showToast('請先貼上範本內容！');
      return;
    }

    setIsAnalyzing(true);
    try {
      // 取得現有的分類，讓 AI 盡量重複使用，避免產生太多相似但不同的分類名稱
      const existingCategories = Array.from(new Set(templates.map(t => t.category))).filter(Boolean);
      const existingCategoriesText = existingCategories.length > 0 
        ? `\n請優先從以下現有分類中選擇最適合的一個：[${existingCategories.join(', ')}]\n如果現有分類都不適合，請再自行建立一個新的分類（例如：知識乾貨、情境故事、搞笑迷因、促銷導購、互動問答等，10字內）。`
        : `\n請給它一個簡短的「分類」(例如：知識乾貨、情境故事、搞笑迷因、促銷導購、互動問答等，10字內)。`;

      const prompt = `請分析以下社群貼文範本，給它一個簡短的「標題」(10字內)。${existingCategoriesText}
請務必只回傳 JSON 格式：{"title": "標題", "category": "分類"}
範本內容：\n${newTemplateText}`;

      const aiClient = await getAIClient();
      if (!aiClient) throw new Error('Gemini API Key is missing or invalid.');
      const response = await aiClient.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: prompt,
        config: { 
          temperature: 0.1, // 降低 temperature 讓分類更穩定
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "簡短的標題(10字內)" },
              category: { type: Type.STRING, description: "分類名稱" }
            },
            required: ["title", "category"]
          }
        },
      });

      const parsedResult = cleanJSONParse(response.text || '{}');
      if (!user) return;

      const newTemplate: Template = {
        id: Date.now().toString(),
        title: parsedResult.title || '未命名範本',
        category: parsedResult.category || '自訂分類',
        text: newTemplateText,
        createdBy: user.uid
      };

      try {
        await setDoc(doc(db, 'templates', newTemplate.id), newTemplate);
        setNewTemplateText('');
        showToast('已成功加入並自動分類！');
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'templates');
      }
    } catch (error: any) {
      console.error('Categorization error:', error);
      showToast(`自動分類失敗：${error?.message || String(error)}`);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleDeleteTemplate = (id: string) => {
    const modal = document.createElement('div');
    modal.className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in';
    modal.innerHTML = `
      <div class="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-xl max-w-sm w-full mx-4 animate-in zoom-in-95 border border-slate-200 dark:border-slate-800">
        <h3 class="text-lg font-bold text-slate-900 dark:text-white mb-2">刪除範本</h3>
        <p class="text-sm text-slate-500 dark:text-slate-400 mb-6">確定要刪除這個範本嗎？此動作無法復原。</p>
        <div class="flex justify-end gap-3">
          <button id="cancel-btn" class="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">取消</button>
          <button id="confirm-btn" class="px-4 py-2 text-sm font-medium text-white bg-red-500 hover:bg-red-600 rounded-lg transition-colors">確定刪除</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    
    document.getElementById('cancel-btn')?.addEventListener('click', () => {
      modal.remove();
    });
    
    document.getElementById('confirm-btn')?.addEventListener('click', async () => {
      try {
        await deleteDoc(doc(db, 'templates', id));
        if (selectedTemplateId === id) setSelectedTemplateId('none');
        modal.remove();
        showToast('已刪除範本');
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, 'templates');
        modal.remove();
      }
    });
  };

  // ============================================================================
  // 💡 執行去 AI 化 (呼叫 LLM API)
  // ============================================================================
  const handleGenerate = async () => {
    // 驗證：需有素材來源，且圖片/網址模式需有對應輸入
    const usingBook = selectedBookId !== 'none';
    const selectedMaterials = usingBook ? bookMaterials.filter(m => checkedMaterialIds.has(m.id)) : [];
    // 生成前閘門（忠實生成第一關）：選書模式必須至少勾 1 顆素材，擋下「沒料硬寫」
    if (usingBook && selectedMaterials.length === 0) {
      showToast('這本書還沒有勾選任何素材——請先在書庫入庫素材，或勾選要使用的素材。');
      return;
    }
    const hasMaterial = rawMaterial.trim().length > 0 || selectedMaterials.length > 0;
    if (inputType === 'text' && !hasMaterial) {
      showToast('請先貼上書籍素材（章節原文／金句／重點摘要）！');
      return;
    }
    if (inputType === 'image' && !imageUrl) {
      showToast('請先上傳圖片，或改用文字素材模式。');
      return;
    }
    if (inputType === 'url' && !urlInput.trim()) {
      showToast('請先貼上網址，或改用文字素材模式。');
      return;
    }

    setIsLoading(true);
    setVersions([]);
    setHashtags([]);
    setActiveVersionIdx(0);
    setToneCheckResult(null);
    setAiPhraseHits([]);
    setNeedsMoreInfo(null);
    setExpandedCitation(null);

    try {
      const actualTone = tone === '自訂' ? customTone : tone;
      const emojiLevel = emojiDensity === 1 ? '極少 (僅在關鍵處點綴)' : emojiDensity === 2 ? '適中 (自然融入)' : '豐富 (活潑強烈)';

      const selectedCat = BOOK_CATEGORIES.find(c => c.id === selectedCategory) || BOOK_CATEGORIES[0];
      const selectedPersona = PERSONAS.find(p => p.id === persona) || PERSONAS[0];
      const stageDef = STAGES.find(s => s.id === audienceStage) || STAGES[0];

      // 素材來源區塊
      // 選書模式：素材顆粒編號化 [M1]…[Mn]，是引用回指（citations）的地基
      const matTypeName = (t: string) => MATERIAL_TYPES.find(x => x.id === t)?.name || t;
      const numberedMaterials: { mid: string; material: BookMaterial }[] = [];
      let materialBlock = rawMaterial.trim();
      if (usingBook) {
        selectedMaterials.forEach((m, i) => numberedMaterials.push({ mid: `M${i + 1}`, material: m }));
        materialBlock = numberedMaterials.map(({ mid, material }) =>
          `[${mid}]（${matTypeName(material.type)}｜出處：${material.sourceLocation}）\n${material.text}`
        ).join('\n\n');
        if (rawMaterial.trim()) {
          materialBlock += `\n\n[M0]（編輯臨時補充素材，僅供本次使用）\n${rawMaterial.trim()}`;
        }
      } else if (inputType === 'image') {
        materialBlock = `（素材來源：使用者上傳的圖片，請辨識圖片中的文字/重點作為素材）${input.trim() ? `\n補充說明：${input.trim()}` : ''}${rawMaterial.trim() ? `\n書籍素材：${rawMaterial.trim()}` : ''}`;
      } else if (inputType === 'url') {
        materialBlock = `（素材來源：以下網址內容）${urlInput}\n請分析此網頁內容作為素材。${input.trim() ? `\n補充說明：${input.trim()}` : ''}${rawMaterial.trim() ? `\n書籍素材：${rawMaterial.trim()}` : ''}`;
      }
      setGenerationMaterials(numberedMaterials);

      // 書籍背景（策展欄位，僅當背景理解用，事實仍以素材為準）
      const selectedBook = usingBook ? books.find(b => b.id === selectedBookId) : undefined;
      const bookBackground = selectedBook
        ? `${selectedBook.summary ? `【本書定位】：${selectedBook.summary}\n` : ''}${selectedBook.targetReader ? `【目標讀者】：${selectedBook.targetReader}\n` : ''}`
        : '';

      let prompt = `你是一位資深的圖書行銷企劃，請根據以下設定，為這本書產出可「直接發佈」的社群貼文。

【書籍名稱】：${bookTitle.trim() || '（未提供，請從素材推斷，或以「這本書」代稱）'}
【作者 / 講者】：${author.trim() || '（未提供）'}
【核心客群 / 痛點標籤】：${painTags.length ? painTags.join('、') : '（未指定，請自行從素材判斷主要受眾與痛點）'}

【受眾生命週期階段】：${stageDef.name}（${stageDef.desc}）
${bookBackground}
${selectedPersona.rules}

【內容分類：分類 ${selectedCat.id} — ${selectedCat.name}】
- 貼文結構：${selectedCat.structure}
- 撰寫指引：${selectedCat.guide}

【發佈平台】：${platform}
【語氣設定】：${actualTone}
【Emoji 濃度（次要，若與人設符號規則衝突，一律以人設規則為準）】：${emojiLevel}
${brandPersona ? `【品牌風格補充】：${brandPersona}\n` : ''}
【書籍素材（唯一可用的事實來源，嚴禁超出此範圍杜撰內容、數據或案例）】：
${materialBlock || '（未提供文字素材，請依補充說明／圖片／網址內容撰寫）'}

# 產出要求
1. 嚴格遵守上面「人設」的四層規則（開頭公式 / 段落節奏 / 符號規則 / 禁止句型），以及「內容分類」的貼文結構。
2. 全程套用系統的去 AI 化禁用詞庫與真人感轉換公式：把抽象理論改寫成「具體動作 + 場景」，能落地就不要講大道理。
3. 【忠實生成鐵則】事實層只能來自【書籍素材】：素材未提及的具體情節、數據、案例、人物、引文，一律不得杜撰。表達方式與行銷語氣可以自由發揮，但事實必須忠實於素材。
4. 請產出「兩個切入點不同」的版本（例如：版本 A — 痛點放大、版本 B — 換位／故事切入），方便 A/B 測試。${usingBook ? `
5. 【引用回指】每個版本都要在 citations 欄位列出「實際用到內容」的素材編號（如 ["M1","M3"]），供編輯核對出處；沒用到的不要列。
6. 【素材不足退場】若素材不足以支撐這個內容分類與階段的貼文（例如需要故事但素材全是數據），不要硬掰：把 needsMoreMaterial 設為 true，並在 missing 欄位具體說明「還缺什麼類型的素材」（此時 versions 可為空陣列）。` : ''}
`;

      if (platform === 'Threads') {
        prompt += `\n【Threads 專屬要求】：\n`;
        if (threadsMainCount === '1') {
          prompt += `- 每個版本為 1 篇完整主文。\n`;
        } else {
          prompt += `- 每個版本為一組 Threads 串文，請將主文拆成 ${threadsMainCount} 篇，每篇之間用「\\n\\n---\\n\\n」分隔。\n`;
        }
        if (threadsIncludeReply) {
          prompt += `- 請在主文之後，額外撰寫 1–2 則「小編補充回文」，並清楚標註【回文】。\n`;
        }
      }

      if (selectedTemplateId !== 'none') {
        const selectedTemplate = templates.find(t => t.id === selectedTemplateId);
        if (selectedTemplate) {
          prompt += `\n【指定爆紅範本 (極重要)】：請深度學習並模仿以下範本的「排版節奏」、「語氣停頓」與「互動方式」，但主題仍以本書素材為準：\n${selectedTemplate.text}\n`;
        }
      }

      prompt += `\n請務必只輸出 JSON 格式，不要包含任何其他文字：
{
  "versions": [
    { "title": "版本 A (切入點說明)", "content": "貼文內容..."${usingBook ? ', "citations": ["M1", "M2"]' : ''} },
    { "title": "版本 B (切入點說明)", "content": "貼文內容..."${usingBook ? ', "citations": ["M3"]' : ''} }
  ],
  "hashtags": [${generateHashtags ? '"#tag1", "#tag2"' : ''}]${usingBook ? ',\n  "needsMoreMaterial": false,\n  "missing": ""' : ''}
}`;

      let contents: any = prompt;
      let tools: any[] = [];
      const modelName = 'gemini-3-flash-preview';

      if (inputType === 'image' && imageUrl) {
        const base64Data = imageUrl.split(',')[1];
        const mimeType = imageUrl.split(';')[0].split(':')[1];
        contents = {
          parts: [
            { text: prompt },
            { inlineData: { data: base64Data, mimeType } }
          ]
        };
      } else if (inputType === 'url' && urlInput.trim()) {
        tools = [{ urlContext: {} }];
      }

      const aiClient = await getAIClient();
      if (!aiClient) throw new Error('Gemini API Key is missing or invalid.');
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          // 選書忠實模式降溫：事實鎖素材、溫度給文采不給事實
          temperature: usingBook ? 0.65 : (selectedTemplateId !== 'none' ? 0.75 : 0.85),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              versions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING, description: "版本標題，例如：版本 A (痛點放大)" },
                    content: { type: Type.STRING, description: "貼文內容" },
                    ...(usingBook ? {
                      citations: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: "此版本實際用到的素材編號，例如 M1、M3"
                      }
                    } : {})
                  },
                  required: usingBook ? ["title", "content", "citations"] : ["title", "content"]
                }
              },
              hashtags: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              ...(usingBook ? {
                needsMoreMaterial: { type: Type.BOOLEAN, description: "素材不足以支撐本次需求時為 true" },
                missing: { type: Type.STRING, description: "素材不足時，具體說明還缺什麼類型的素材" }
              } : {})
            },
            required: usingBook ? ["versions", "hashtags", "needsMoreMaterial"] : ["versions", "hashtags"]
          },
          tools: tools.length > 0 ? tools : undefined,
        },
      });

      let text = response.text || '{}';
      text = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
      const result = JSON.parse(text);
      const generatedVersions: Version[] = result.versions || [];
      const generatedHashtags: string[] = result.hashtags || [];

      // 生成後閘門（忠實生成第二關）：模型回報素材不足 → 顯示缺什麼，不硬出文案
      if (usingBook && result.needsMoreMaterial) {
        setNeedsMoreInfo(result.missing || '模型判斷目前素材不足以支撐這個內容分類，請到書庫補充素材。');
        if (generatedVersions.length === 0) {
          setIsLoading(false);
          return; // 沒有可信的產出，不進歷史紀錄
        }
      }

      setVersions(generatedVersions);
      setHashtags(generatedHashtags);

      // 去 AI 化過濾：偵測殘留的機器人味詞彙
      const hits = detectAIPhrases(generatedVersions.map(v => v.content).join('\n'));
      setAiPhraseHits(hits);

      const historyInput = bookTitle.trim()
        ? `《${bookTitle.trim()}》｜分類 ${selectedCat.id} ${selectedCat.name}｜人設 ${selectedPersona.id} ${selectedPersona.name}`
        : `圖書行銷｜分類 ${selectedCat.id} ${selectedCat.name}｜人設 ${selectedPersona.id}`;

      saveHistory({
        id: Date.now().toString(),
        timestamp: Date.now(),
        input: historyInput,
        versions: generatedVersions,
        hashtags: generatedHashtags,
        platform,
        bookTitle: bookTitle.trim(),
        author: author.trim(),
        painTags,
        audienceStage,
        category: `分類 ${selectedCat.id}：${selectedCat.name}`,
        persona: `${selectedPersona.id}．${selectedPersona.name}`,
        // 可複現/可稽核：這次生成用了哪本書、哪幾顆素材
        ...(usingBook ? { bookId: selectedBookId, usedMaterialIds: selectedMaterials.map(m => m.id) } : {}),
      });

      // 同步至 Google 試算表 (如果已設定)
      if (googleSheetUrl) {
        try {
          const payload = {
            userName: user?.displayName || user?.email || '未知使用者',
            bookTitle: bookTitle.trim(),
            author: author.trim(),
            audienceStage,
            category: `分類 ${selectedCat.id}：${selectedCat.name}`,
            persona: `${selectedPersona.id}．${selectedPersona.name}`,
            input: historyInput,
            versionA: generatedVersions[0]?.content || '',
            versionB: generatedVersions[1]?.content || '',
            platform: platform,
          };
          fetch(googleSheetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
          }).catch(e => console.error('Sheet sync error:', e));
        } catch (e) {
          console.error('Failed to sync to sheet', e);
        }
      }

    } catch (error: any) {
      console.error('Generation error:', error);
      showToast(`生成失敗：${error.message || '請檢查 API 連線或稍後再試。'}`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopy = async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已複製到剪貼簿！');
    } catch (err) {
      showToast('複製失敗，請手動複製。');
    }
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const restoreHistory = (item: HistoryItem) => {
    setVersions(item.versions);
    setHashtags(item.hashtags);
    setPlatform(item.platform);
    if (item.bookTitle !== undefined) setBookTitle(item.bookTitle || '');
    if (item.author !== undefined) setAuthor(item.author || '');
    if (item.painTags) setPainTags(item.painTags);
    if (item.audienceStage) setAudienceStage(item.audienceStage as 'TOFU' | 'MOFU' | 'BOFU');
    setActiveTab('generator');
    setActiveVersionIdx(0);
    setAiPhraseHits(detectAIPhrases(item.versions.map(v => v.content).join('\n')));
    showToast('已載入歷史紀錄');
  };

  const handleTextSelection = () => {
    if (!textareaRef.current) return;
    const textarea = textareaRef.current;
    
    // Check if there is a selection
    if (textarea.selectionStart !== textarea.selectionEnd) {
      const selectedText = textarea.value.substring(textarea.selectionStart, textarea.selectionEnd);
      
      // Calculate position for the menu
      const rect = textarea.getBoundingClientRect();
      
      setSelection({
        start: textarea.selectionStart,
        end: textarea.selectionEnd,
        text: selectedText,
        versionIdx: activeVersionIdx
      });
      
      // Position menu near the top of the textarea, centered
      setRewriteMenuPos({
        top: rect.top + window.scrollY + 20,
        left: rect.left + window.scrollX + (rect.width / 2) - 150
      });
    } else {
      setSelection(null);
      setRewriteMenuPos(null);
    }
  };

  const handleRewrite = async (command: string) => {
    if (!selection) return;
    
    setIsRewriting(true);
    try {
      const prompt = `請根據以下指令修改這段文字：\n指令：${command}\n\n原始文字：\n${selection.text}\n\n請直接輸出修改後的文字，不要有任何額外的解釋或引言。`;
      
      const aiClient = await getAIClient();
      if (!aiClient) throw new Error('Gemini API Key is missing or invalid.');
      const response = await aiClient.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: prompt,
        config: {
          temperature: 0.7,
        },
      });
      
      const newText = response.text || '';
      
      // Update the version content
      const newVersions = [...versions];
      const currentContent = newVersions[selection.versionIdx].content;
      
      const updatedContent = 
        currentContent.substring(0, selection.start) + 
        newText + 
        currentContent.substring(selection.end);
        
      newVersions[selection.versionIdx].content = updatedContent;
      setVersions(newVersions);
      setToneCheckResult(null); // Reset tone check result when content changes
      
      showToast('局部改寫完成！');
    } catch (error) {
      console.error('Rewrite error:', error);
      showToast('改寫失敗，請稍後再試。');
    } finally {
      setIsRewriting(false);
      setSelection(null);
      setRewriteMenuPos(null);
    }
  };

  const handleCheckTone = async () => {
    if (versions.length === 0) return;
    const content = versions[activeVersionIdx].content;
    if (!content.trim()) return;

    setIsCheckingTone(true);
    try {
      const prompt = `請以專業社群編輯的角度，檢測以下文案的「人味指數」（是否像真人寫的，還是有濃厚的 AI 機器人味）。
請給出 1 到 100 的評分（100 分代表完全像真人，0 分代表非常生硬的 AI 味）。
並給出簡短的分析（50字內）以及 1-2 個具體的修改建議。

請務必只回傳 JSON 格式：
{
  "score": 85,
  "analysis": "語氣自然，但部分轉折詞略顯生硬。",
  "suggestions": ["將『總而言之』改為『總之』或直接刪除", "結尾可以多加一個互動問句"]
}

文案內容：
${content}`;

      const aiClient = await getAIClient();
      if (!aiClient) throw new Error('Gemini API Key is missing or invalid.');
      const response = await aiClient.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: prompt,
        config: { 
          temperature: 0.2, 
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              score: { type: Type.NUMBER, description: "1 到 100 的評分" },
              analysis: { type: Type.STRING, description: "簡短的分析（50字內）" },
              suggestions: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "1-2 個具體的修改建議"
              }
            },
            required: ["score", "analysis", "suggestions"]
          }
        },
      });

      const result = cleanJSONParse(response.text || '{}');
      setToneCheckResult({
        score: result.score || 0,
        analysis: result.analysis || '無法分析',
        suggestions: result.suggestions || []
      });
      showToast('語氣檢測完成！');
    } catch (error) {
      console.error('Tone check error:', error);
      showToast('語氣檢測失敗，請重試。');
    } finally {
      setIsCheckingTone(false);
    }
  };

  // Close rewrite menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (selection && textareaRef.current && !textareaRef.current.contains(e.target as Node)) {
        // Don't close if clicking on the menu itself (we'll handle this with stopPropagation on the menu)
        setSelection(null);
        setRewriteMenuPos(null);
      }
    };
    
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [selection]);

  const groupedTemplates = templates.reduce((acc, template) => {
    if (!acc[template.category]) acc[template.category] = [];
    acc[template.category].push(template);
    return acc;
  }, {} as Record<string, Template[]>);

  if (!isAuthReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="bg-white dark:bg-slate-900 p-8 rounded-3xl shadow-xl max-w-md w-full text-center border border-slate-200 dark:border-slate-800">
          <div className="w-16 h-16 bg-indigo-100 dark:bg-indigo-900/50 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Feather className="w-8 h-8 text-indigo-600 dark:text-indigo-400" />
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-800 dark:text-slate-100 mb-2">去 AI 化圖書行銷文案產生器</h1>
          <p className="text-slate-600 dark:text-slate-400 mb-8">請登入以存取團隊共用的風格設定檔與歷史紀錄</p>
          <button
            onClick={loginWithGoogle}
            className="w-full flex items-center justify-center gap-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-6 py-3.5 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
              <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
              <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
              <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
            </svg>
            使用 Google 帳號登入
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans flex flex-col transition-colors duration-200">
      
      {/* Header */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 py-4 flex flex-col sm:flex-row justify-between items-center gap-4 shadow-sm z-10">
        <div className="flex items-center gap-3">
          <div className="bg-indigo-600 dark:bg-indigo-500 p-2 rounded-lg shadow-sm">
            <Feather className="w-5 h-5 text-white" />
          </div>
          <h1 className="font-display text-xl font-bold tracking-tight text-slate-800 dark:text-slate-100">去 AI 化圖書行銷文案產生器</h1>
        </div>
        
        <div className="flex items-center gap-2 sm:gap-4">
          {/* 頁籤導覽列 */}
          <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl overflow-x-auto hide-scrollbar max-w-[60vw] sm:max-w-none">
            <button
              onClick={() => setActiveTab('generator')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'generator' ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-400 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <PenTool className="w-4 h-4" />
              <span className="hidden sm:inline">去 AI 化生成</span>
            </button>
            <button
              onClick={() => setActiveTab('books')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'books' ? 'bg-white dark:bg-slate-700 text-sky-600 dark:text-sky-400 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span className="hidden sm:inline">書庫</span>
            </button>
            <button
              onClick={() => setActiveTab('library')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'library' ? 'bg-white dark:bg-slate-700 text-amber-600 dark:text-amber-400 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <LayoutTemplate className="w-4 h-4" />
              <span className="hidden sm:inline">爆紅範本庫</span>
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'history' ? 'bg-white dark:bg-slate-700 text-emerald-600 dark:text-emerald-400 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <History className="w-4 h-4" />
              <span className="hidden sm:inline">歷史紀錄</span>
            </button>
          </div>

          <div className="flex items-center gap-1 sm:gap-2">
            {/* Desktop Buttons */}
            <div className="hidden md:flex items-center gap-1">
              <button 
                onClick={() => setShowApiKeyModal(true)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors text-sm font-medium"
                title="管理 API Key"
              >
                <div className={`w-2 h-2 rounded-full ${localApiKey ? 'bg-emerald-500' : 'bg-rose-500'}`}></div>
                API Key
              </button>
              <button 
                onClick={() => setShowSettingsModal(true)}
                className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
                title="系統設定 (Google Sheet 綁定)"
              >
                <Settings className="w-5 h-5" />
              </button>
              <button 
                onClick={handleExportData}
                className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
                title="匯出備份資料"
              >
                <Download className="w-5 h-5" />
              </button>
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
                title="匯入備份資料"
              >
                <Upload className="w-5 h-5" />
              </button>
            </div>

            {/* Mobile Menu Dropdown */}
            <div className="relative md:hidden">
              <button 
                onClick={() => setShowMobileMenu(!showMobileMenu)}
                className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
              >
                <MoreVertical className="w-5 h-5" />
              </button>
              
              {showMobileMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowMobileMenu(false)}></div>
                  <div className="absolute right-0 mt-2 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-lg border border-slate-200 dark:border-slate-700 py-2 z-50">
                    <button 
                      onClick={() => { setShowApiKeyModal(true); setShowMobileMenu(false); }}
                      className="w-full flex items-center justify-between px-4 py-3 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <div className="flex items-center gap-3">
                        <Settings className="w-4 h-4" /> API Key
                      </div>
                      <div className={`w-2 h-2 rounded-full flex-shrink-0 ${localApiKey ? 'bg-emerald-500' : 'bg-rose-500'}`}></div>
                    </button>
                    <button 
                      onClick={() => { setShowSettingsModal(true); setShowMobileMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <Settings className="w-4 h-4" /> 系統設定
                    </button>
                    <button 
                      onClick={() => { handleExportData(); setShowMobileMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <Download className="w-4 h-4" /> 匯出備份資料
                    </button>
                    <button 
                      onClick={() => { fileInputRef.current?.click(); setShowMobileMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <Upload className="w-4 h-4" /> 匯入備份資料
                    </button>
                  </div>
                </>
              )}
            </div>

            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleImportData} 
              accept=".json" 
              className="hidden" 
            />

            {/* Dark Mode Toggle */}
            <button 
              onClick={toggleDarkMode}
              className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
            >
              {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>

            {/* User Profile & Logout */}
            <div className="flex items-center gap-2 border-l border-slate-200 dark:border-slate-700 pl-2 ml-1">
              {user?.photoURL ? (
                <img src={user.photoURL} alt="Avatar" className="w-8 h-8 rounded-full" referrerPolicy="no-referrer" />
              ) : (
                <UserCircle className="w-8 h-8 text-slate-500 dark:text-slate-400" />
              )}
              <button 
                onClick={logout}
                className="p-2 rounded-full hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
                title="登出"
              >
                <LogOut className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 md:p-6 min-h-0">
        
        {/* ========================================================================= */}
        {/* 頁籤 1：去 AI 化生成器 */}
        {/* ========================================================================= */}
        {activeTab === 'generator' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 h-full">
            
            {/* 左欄：輸入與設定區 */}
            <div className="flex flex-col gap-4 lg:h-[calc(100vh-140px)]">
              
              {/* 書籍基本資訊 */}
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col gap-4">
                <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-indigo-500" /> 書籍基本資訊
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-bold text-slate-500 dark:text-slate-400">書籍名稱</label>
                    <input
                      type="text"
                      value={bookTitle}
                      onChange={(e) => setBookTitle(e.target.value)}
                      placeholder="例如：原子習慣"
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-bold text-slate-500 dark:text-slate-400">作者 / 講者</label>
                    <input
                      type="text"
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                      placeholder="例如：詹姆斯·克利爾"
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {/* 核心客群 / 痛點標籤 */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1"><Tag className="w-3 h-3" /> 核心客群 / 痛點標籤</label>
                  {painTags.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-1">
                      {painTags.map(tag => (
                        <span key={tag} className="flex items-center gap-1 text-xs font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/30 px-2 py-1 rounded-full border border-indigo-100 dark:border-indigo-800/50">
                          {tag}
                          <button onClick={() => removePainTag(tag)} className="hover:text-red-500 transition-colors">
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <input
                    type="text"
                    value={painTagInput}
                    onChange={(e) => setPainTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ',') && painTagInput.trim()) {
                        e.preventDefault();
                        addPainTag(painTagInput);
                      }
                    }}
                    placeholder="輸入後按 Enter 新增，例如：時間管理"
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {PAIN_POINT_PRESETS.filter(t => !painTags.includes(t)).map(t => (
                      <button
                        key={t}
                        onClick={() => addPainTag(t)}
                        className="text-xs text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 hover:text-indigo-600 dark:hover:text-indigo-400 px-2 py-1 rounded-full transition-colors"
                      >
                        + {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 行銷漏斗與智慧派工 */}
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col gap-4">
                <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                  <Settings2 className="w-4 h-4 text-indigo-500" /> 行銷漏斗與人設派工
                </h2>

                {/* 受眾生命週期階段 */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400">受眾生命週期階段</label>
                  <div className="grid grid-cols-3 gap-2">
                    {STAGES.map(s => (
                      <button
                        key={s.id}
                        onClick={() => handleStageChange(s.id)}
                        className={`flex flex-col items-center gap-0.5 px-2 py-2.5 rounded-xl border text-center transition-all ${
                          audienceStage === s.id
                            ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-300 dark:hover:border-indigo-700'
                        }`}
                      >
                        <span className="text-xs font-bold">{s.name}</span>
                        <span className={`text-[10px] ${audienceStage === s.id ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}`}>{s.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 內容分類選擇（依漏斗高亮推薦） */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center justify-between">
                    <span>內容分類</span>
                    <span className="text-[10px] font-normal text-indigo-500">✨ 已依「{STAGES.find(s => s.id === audienceStage)?.name}」高亮推薦</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {BOOK_CATEGORIES.map(cat => {
                      const recommended = (STAGE_CATEGORY_MAP[audienceStage] || []).includes(cat.id);
                      const active = selectedCategory === cat.id;
                      return (
                        <button
                          key={cat.id}
                          onClick={() => setSelectedCategory(cat.id)}
                          title={cat.structure}
                          className={`flex items-start gap-2 px-3 py-2 rounded-xl border text-left transition-all ${
                            active
                              ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm'
                              : recommended
                                ? 'bg-indigo-50 dark:bg-indigo-900/20 border-indigo-200 dark:border-indigo-800/50 text-indigo-700 dark:text-indigo-300 hover:border-indigo-400'
                                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-slate-300'
                          }`}
                        >
                          <span className={`text-xs font-black shrink-0 ${active ? 'text-white' : recommended ? 'text-indigo-500' : 'text-slate-400'}`}>{cat.id}</span>
                          <span className="flex flex-col">
                            <span className="text-xs font-bold flex items-center gap-1">
                              {cat.name}
                              {recommended && !active && <span className="text-[9px] px-1 rounded bg-indigo-100 dark:bg-indigo-800/60 text-indigo-600 dark:text-indigo-300">推薦</span>}
                            </span>
                            <span className={`text-[10px] leading-tight ${active ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}`}>{cat.stage}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 leading-relaxed">
                    結構：{BOOK_CATEGORIES.find(c => c.id === selectedCategory)?.structure}
                  </p>
                </div>

                {/* 人設選擇 A/B/C */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1"><UserCircle className="w-3 h-3" /> 人設選擇</label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {PERSONAS.map(p => {
                      const active = persona === p.id;
                      return (
                        <button
                          key={p.id}
                          onClick={() => setPersona(p.id)}
                          className={`flex flex-col items-start gap-0.5 px-3 py-2.5 rounded-xl border text-left transition-all ${
                            active
                              ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-300 dark:hover:border-indigo-700'
                          }`}
                        >
                          <span className="text-xs font-bold flex items-center gap-1">{p.emoji} {p.id}．{p.name}</span>
                          <span className={`text-[10px] leading-tight ${active ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}`}>{p.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{PERSONAS.find(p => p.id === persona)?.match}</p>
                </div>
              </div>

              {/* 選書帶入素材（共用書庫）：一次建檔、重複使用，AI 只依素材生成 */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-sky-200 dark:border-sky-900/60 overflow-hidden">
                <div className="bg-sky-50/80 dark:bg-sky-900/20 px-5 py-3.5 border-b border-sky-200 dark:border-sky-900/60 flex items-center justify-between gap-3 flex-wrap">
                  <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-sky-500" />
                    從書庫選書（AI 只依素材生成，可查證）
                  </h2>
                  <select
                    value={selectedBookId}
                    onChange={(e) => handleSelectBook(e.target.value)}
                    className="text-sm px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none focus:border-sky-400 max-w-[60vw]"
                  >
                    <option value="none">不選書（手動貼素材）</option>
                    {[...books].sort((a, b) => (a.status === 'ready' ? -1 : 1) - (b.status === 'ready' ? -1 : 1)).map(b => (
                      <option key={b.id} value={b.id}>{b.status === 'ready' ? '' : '〔草稿〕'}《{b.title || '未命名'}》{b.author ? `｜${b.author}` : ''}</option>
                    ))}
                  </select>
                </div>
                {selectedBookId !== 'none' && (
                  <div className="px-5 py-3 flex flex-col gap-2">
                    {loadingMaterials ? (
                      <div className="flex items-center gap-2 text-sm text-slate-400 py-2"><Loader2 className="w-4 h-4 animate-spin" /> 載入素材中…</div>
                    ) : bookMaterials.length === 0 ? (
                      <div className="text-sm text-amber-600 dark:text-amber-400 py-1">
                        ⚠ 這本書還沒有素材——請先到「書庫」分頁入庫（金句／摘要／重點，每顆帶出處），AI 才有可信的事實來源。
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-slate-400">勾選要餵給 AI 的素材（已驗證的預設勾選）：已選 {checkedMaterialIds.size} / {bookMaterials.length} 顆</span>
                          {checkedMaterialIds.size > 0 && checkedMaterialIds.size < 3 && (
                            <span className="text-[11px] text-amber-500">素材偏少，建議 3 顆以上，產出較不易單薄</span>
                          )}
                        </div>
                        <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto">
                          {bookMaterials.map(m => (
                            <label key={m.id} className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                              checkedMaterialIds.has(m.id)
                                ? 'bg-sky-50/60 dark:bg-sky-900/20 border-sky-200 dark:border-sky-800'
                                : 'bg-slate-50 dark:bg-slate-800/40 border-transparent opacity-70'
                            }`}>
                              <input type="checkbox" className="mt-1 rounded" checked={checkedMaterialIds.has(m.id)} onChange={() => toggleMaterialChecked(m.id)} />
                              <div className="min-w-0 flex-1">
                                <p className="text-xs text-slate-700 dark:text-slate-200 line-clamp-2 whitespace-pre-wrap">{m.text}</p>
                                <p className="text-[10px] text-slate-400 mt-0.5">
                                  {MATERIAL_TYPES.find(t => t.id === m.type)?.name || m.type} · {m.sourceLocation}{!m.verified && ' · 未驗證'}
                                </p>
                              </div>
                            </label>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* 書籍素材庫 */}
              <div className="flex-1 flex flex-col bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden min-h-[220px]">
                <div className="bg-slate-50/80 dark:bg-slate-800/50 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                    {selectedBookId !== 'none' ? '臨時補充素材（選填，僅本次使用，不入書庫）' : '書籍素材庫'}
                  </h2>
                  <div className="flex bg-slate-200 dark:bg-slate-700 p-1 rounded-lg overflow-x-auto whitespace-nowrap">
                    <button onClick={() => setInputType('text')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'text' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>文字素材</button>
                    <button onClick={() => setInputType('image')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'image' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>圖片</button>
                    <button onClick={() => setInputType('url')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'url' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>網址</button>
                  </div>
                </div>

                {/* 圖片 / 網址 輔助來源 */}
                {inputType === 'image' && (
                  <div className="px-5 pt-4 flex flex-col items-center gap-3">
                    {imageUrl ? (
                      <div className="relative w-full max-w-xs">
                        <img src={imageUrl} alt="Uploaded preview" className="w-full h-auto max-h-40 object-contain rounded-lg border border-slate-200 dark:border-slate-700" />
                        <button
                          onClick={() => { setImageUrl(''); setImageFile(null); }}
                          className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 shadow-md hover:bg-red-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <label className="w-full min-h-[110px] flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                        <div className="flex flex-col items-center justify-center py-5">
                          <Upload className="w-6 h-6 mb-2 text-slate-400" />
                          <p className="text-sm text-slate-500 dark:text-slate-400"><span className="font-semibold">點擊上傳</span> 書封 / 書訊圖片</p>
                          <p className="text-xs text-slate-400">支援 PNG, JPG, JPEG</p>
                        </div>
                        <input
                          type="file"
                          className="hidden"
                          accept="image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              setImageFile(file);
                              const reader = new FileReader();
                              reader.onloadend = () => setImageUrl(reader.result as string);
                              reader.readAsDataURL(file);
                            }
                          }}
                        />
                      </label>
                    )}
                  </div>
                )}

                {inputType === 'url' && (
                  <div className="px-5 pt-4 flex flex-col gap-2">
                    <label className="text-xs font-bold text-slate-500 dark:text-slate-400">書訊 / 導讀網址</label>
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com/book"
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                )}

                {/* 素材大文字框（章節原文 / 精華金句 / 重點摘要） */}
                <div className="flex-1 flex flex-col p-5 pt-3 gap-1 min-h-[160px]">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-500 dark:text-slate-400">
                      {inputType === 'text' ? '章節原文 / 精華金句 / 重點摘要' : '書籍素材（選填，可與上方來源並用）'}
                    </label>
                    <span className="text-[11px] text-slate-400">{rawMaterial.length} 字</span>
                  </div>
                  <textarea
                    value={rawMaterial}
                    onChange={(e) => setRawMaterial(e.target.value)}
                    placeholder={inputType === 'text'
                      ? '直接貼上書中段落、金句或大綱（支援 1000 字以上）。這是 AI 唯一的事實素材來源，越完整越不會產生罐頭話。'
                      : '（選填）補充圖片／網址之外的書中重點…'}
                    className="flex-1 w-full resize-none focus:outline-none text-slate-700 dark:text-slate-200 leading-relaxed text-base bg-transparent"
                  />
                  {inputType !== 'text' && (
                    <textarea
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder="（選填）針對圖片／網址的補充提示…"
                      className="w-full mt-2 p-3 h-16 resize-none rounded-lg border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-200 text-sm bg-slate-50 dark:bg-slate-800"
                    />
                  )}
                </div>
              </div>

              {/* 進階設定 */}
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col gap-4">
                <button
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="flex items-center justify-between w-full text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                >
                  <span className="flex items-center gap-2"><Settings2 className="w-4 h-4" /> 進階設定 (平台、語氣、風格微調)</span>
                  <ChevronRight className={`w-4 h-4 transition-transform ${showAdvanced ? 'rotate-90' : ''}`} />
                </button>

                {showAdvanced && (
                  <div className="flex flex-col gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 animate-in fade-in slide-in-from-top-2">

                    {/* 平台與語氣 */}
                    <div className="flex flex-wrap items-center gap-3">
                      <select
                        value={platform}
                        onChange={(e) => setPlatform(e.target.value)}
                        className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="IG 貼文">IG 貼文</option>
                        <option value="Threads">Threads</option>
                        <option value="Facebook">Facebook</option>
                      </select>
                      <select
                        value={tone}
                        onChange={(e) => handleToneChange(e.target.value)}
                        className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="專業清晰">專業清晰</option>
                        <option value="輕鬆幽默">輕鬆幽默</option>
                        <option value="溫暖知性">溫暖知性</option>
                        <option value="自訂">✨ 自訂語氣...</option>
                      </select>
                      {tone === '自訂' && (
                        <input
                          type="text"
                          value={customTone}
                          onChange={(e) => handleCustomToneChange(e.target.value)}
                          placeholder="例如：毒舌書評、暖心書店店長"
                          className="flex-1 min-w-[150px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      )}
                    </div>

                    {/* 風格設定檔 + AI 學習風格 */}
                    <div className="flex items-center justify-between bg-indigo-50 dark:bg-indigo-900/20 p-3 rounded-xl border border-indigo-100 dark:border-indigo-800/50">
                      <div className="flex items-center gap-3 flex-1">
                        <div className="bg-indigo-100 dark:bg-indigo-900/50 p-1.5 rounded-lg">
                          <UserCircle className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                        </div>
                        <div className="flex flex-col flex-1">
                          <label className="text-xs font-bold text-indigo-600 dark:text-indigo-400">風格設定檔 (選填微調)</label>
                          <div className="flex items-center gap-2">
                            <select
                              value={activeProfileId}
                              onChange={(e) => handleProfileChange(e.target.value)}
                              className="bg-transparent text-sm font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer flex-1"
                            >
                              {profiles.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                            {profiles.length > 1 && (
                              <button
                                onClick={() => handleDeleteProfile(activeProfileId)}
                                className="p-1 text-slate-400 hover:text-red-500 transition-colors"
                                title="刪除此設定檔"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={() => setShowProfileModal(true)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 text-xs font-bold rounded-lg shadow-sm hover:shadow transition-all border border-indigo-100 dark:border-indigo-700 ml-2 shrink-0"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">讓 AI 學習我的風格</span>
                        <span className="sm:hidden">學習風格</span>
                      </button>
                    </div>

                    {/* 品牌風格補充 */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-bold text-slate-500 dark:text-slate-400">品牌風格補充 (Brand Voice)</label>
                      <textarea
                        id="brandPersonaTextarea"
                        value={brandPersona}
                        onChange={(e) => handlePersonaChange(e.target.value)}
                        placeholder="例如：我們是主打職場成長書的獨立書店，語氣像懂你的前輩…（會疊加在人設之上）"
                        rows={2}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                      />
                    </div>

                    {/* Emoji 與 Hashtag */}
                    <div className="flex flex-wrap items-center gap-6">
                      <div className="flex items-center gap-3 flex-1 min-w-[200px]">
                        <label className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1"><Smile className="w-3 h-3"/> Emoji 濃度</label>
                        <input
                          type="range" min="1" max="3" step="1"
                          value={emojiDensity}
                          onChange={(e) => handleEmojiDensityChange(Number(e.target.value))}
                          className="flex-1 accent-indigo-600"
                        />
                        <span className="text-xs text-slate-400 w-8">{emojiDensity === 1 ? '極少' : emojiDensity === 2 ? '適中' : '豐富'}</span>
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={generateHashtags}
                          onChange={(e) => handleGenerateHashtagsChange(e.target.checked)}
                          className="w-4 h-4 text-indigo-600 rounded border-slate-300 dark:border-slate-600 focus:ring-indigo-500"
                        />
                        <span className="text-sm font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1"><Hash className="w-3 h-3"/> 自動生成 Hashtags</span>
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 -mt-2">💡 Emoji 濃度為輔助設定；若與所選人設的符號規則衝突，一律以人設規則為準。</p>

                    {/* 指定爆紅範本 */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-bold text-slate-500 dark:text-slate-400">指定爆紅範本學習</label>
                      <div className="flex items-center bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg px-2 overflow-hidden focus-within:ring-2 focus-within:ring-amber-500">
                        <BookOpen className="w-4 h-4 text-amber-600 dark:text-amber-500 ml-1 shrink-0" />
                        <select
                          value={selectedTemplateId}
                          onChange={(e) => setSelectedTemplateId(e.target.value)}
                          className="bg-transparent text-sm font-medium text-amber-900 dark:text-amber-400 py-2.5 px-2 focus:outline-none cursor-pointer w-full"
                        >
                          <option value="none">不使用爆紅範本</option>
                          {Object.entries(groupedTemplates).map(([category, items]: [string, Template[]]) => (
                            <optgroup key={category} label={`📁 ${category}`}>
                              {items.map(t => (
                                <option key={t.id} value={t.id}>{t.title}</option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Threads 專屬設定 */}
                    {platform === 'Threads' && (
                      <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-slate-600 dark:text-slate-300">主文拆分：</span>
                          <select
                            value={threadsMainCount}
                            onChange={(e) => setThreadsMainCount(e.target.value)}
                            className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            <option value="1">不拆分 (1篇)</option>
                            <option value="2">拆成 2 篇</option>
                            <option value="3">拆成 3 篇</option>
                            <option value="4">拆成 4 篇</option>
                            <option value="5">拆成 5 篇</option>
                          </select>
                        </div>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={threadsIncludeReply}
                            onChange={(e) => setThreadsIncludeReply(e.target.checked)}
                            className="w-4 h-4 text-indigo-600 rounded border-slate-300 dark:border-slate-600 focus:ring-indigo-500"
                          />
                          <span className="text-sm font-medium text-slate-600 dark:text-slate-300">搭配小編回文 (補充/導購)</span>
                        </label>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 執行按鈕 */}
              <button
                onClick={handleGenerate}
                disabled={isLoading
                  || (selectedBookId !== 'none' && checkedMaterialIds.size === 0)
                  || (selectedBookId === 'none' && inputType === 'text' && !rawMaterial.trim())
                  || (inputType === 'image' && !imageUrl) || (inputType === 'url' && !urlInput.trim())}
                className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 dark:disabled:bg-indigo-800 disabled:cursor-not-allowed text-white font-semibold py-4 px-6 rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2 text-base active:scale-[0.99] shrink-0"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>A/B 測試版本生成中...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-5 h-5" />
                    <span>執行去 AI 化 (產出雙版本)</span>
                  </>
                )}
              </button>
            </div>

            {/* 右欄：輸出區 */}
            <div className="flex flex-col lg:h-[calc(100vh-140px)] min-h-[500px]">

              {/* 素材不足退場（忠實生成第二關）：模型判斷素材不夠，主動要料而不是硬掰 */}
              {needsMoreInfo && (
                <div className="mb-3 p-4 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 text-sm text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
                  <span className="text-base leading-none pt-0.5">⚠️</span>
                  <div>
                    <b>素材不足，AI 沒有硬掰。</b>還缺：{needsMoreInfo}
                    <button onClick={() => setActiveTab('books')} className="ml-2 underline font-medium hover:text-amber-600">去書庫補素材 →</button>
                  </div>
                </div>
              )}

              <div className="flex-1 flex flex-col bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden relative">

                {/* 版本切換 Tabs */}
                {versions.length > 3 ? (
                  <div className="bg-indigo-50/50 dark:bg-indigo-950/30 px-4 py-3 border-b border-indigo-100 dark:border-indigo-900/50 flex items-center gap-3">
                    <label className="text-sm font-bold text-indigo-900 dark:text-indigo-200 whitespace-nowrap">
                      選擇貼文 ({activeVersionIdx + 1}/{versions.length})
                    </label>
                    <select
                      value={activeVersionIdx}
                      onChange={(e) => setActiveVersionIdx(Number(e.target.value))}
                      className="flex-1 bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500 truncate"
                    >
                      {versions.map((v, idx) => (
                        <option key={idx} value={idx}>{v.title}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="bg-indigo-50/50 dark:bg-indigo-950/30 px-2 pt-2 border-b border-indigo-100 dark:border-indigo-900/50 flex gap-2 overflow-x-auto">
                    {versions.length > 0 ? (
                      versions.map((v, idx) => (
                        <button
                          key={idx}
                          onClick={() => setActiveVersionIdx(idx)}
                          className={`px-4 py-2.5 text-sm font-bold rounded-t-lg transition-colors whitespace-nowrap ${
                            activeVersionIdx === idx 
                              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border-t border-x border-indigo-100 dark:border-indigo-900/50 -mb-[1px]' 
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                          }`}
                        >
                          {v.title}
                        </button>
                      ))
                    ) : (
                      <div className="px-4 py-2.5 text-sm font-bold text-indigo-900 dark:text-indigo-400 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                        小編語氣 (去 AI 化)
                      </div>
                    )}
                  </div>
                )}

                {/* 內容區 */}
                <div className="flex-1 relative group">
                  <textarea
                    ref={textareaRef}
                    value={versions.length > 0 ? versions[activeVersionIdx].content : ''}
                    onChange={(e) => {
                      if (versions.length === 0) return;
                      const newVersions = [...versions];
                      newVersions[activeVersionIdx].content = e.target.value;
                      setVersions(newVersions);
                    }}
                    onSelect={handleTextSelection}
                    onMouseUp={handleTextSelection}
                    onKeyUp={handleTextSelection}
                    placeholder="翻譯結果將顯示於此，您可以直接在此進行微調..."
                    className="absolute inset-0 w-full h-full p-5 resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-800 dark:text-slate-200 leading-relaxed text-base bg-transparent"
                  />
                  
                  {/* 局部改寫選單 */}
                  {selection && rewriteMenuPos && (
                    <div 
                      className="fixed z-50 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-200 dark:border-slate-700 p-2 flex flex-col gap-1 animate-in fade-in zoom-in-95 duration-200"
                      style={{ top: `${rewriteMenuPos.top}px`, left: `${rewriteMenuPos.left}px` }}
                      onMouseDown={(e) => e.stopPropagation()} // Prevent closing when clicking inside menu
                    >
                      <div className="text-xs font-bold text-slate-500 dark:text-slate-400 px-2 py-1 border-b border-slate-100 dark:border-slate-700 mb-1">
                        ✨ AI 局部改寫
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <button onClick={() => handleRewrite('換個說法，更口語一點')} disabled={isRewriting} className="text-sm text-left px-3 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-md text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50">更口語</button>
                        <button onClick={() => handleRewrite('讓語氣更專業、更有說服力')} disabled={isRewriting} className="text-sm text-left px-3 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-md text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50">更專業</button>
                        <button onClick={() => handleRewrite('縮短這段文字，保留重點')} disabled={isRewriting} className="text-sm text-left px-3 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-md text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50">縮短</button>
                        <button onClick={() => handleRewrite('擴寫這段文字，增加細節與情感')} disabled={isRewriting} className="text-sm text-left px-3 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-md text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50">擴寫</button>
                        <button onClick={() => handleRewrite('放大痛點，讓讀者更有共鳴')} disabled={isRewriting} className="text-sm text-left px-3 py-1.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-md text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50 col-span-2">放大痛點</button>
                      </div>
                      <div className="flex gap-1 mt-1 pt-1 border-t border-slate-100 dark:border-slate-700">
                        <input
                          type="text"
                          value={customRewriteCmd}
                          onChange={(e) => setCustomRewriteCmd(e.target.value)}
                          placeholder="自訂修改指令..."
                          className="flex-1 text-sm px-2 py-1.5 border border-slate-200 dark:border-slate-600 rounded-md bg-slate-50 dark:bg-slate-700 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && customRewriteCmd.trim()) {
                              handleRewrite(customRewriteCmd);
                              setCustomRewriteCmd('');
                            }
                          }}
                        />
                        <button
                          onClick={() => {
                            if (customRewriteCmd.trim()) {
                              handleRewrite(customRewriteCmd);
                              setCustomRewriteCmd('');
                            }
                          }}
                          disabled={isRewriting || !customRewriteCmd.trim()}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white px-2 py-1.5 rounded-md text-sm disabled:opacity-50 flex items-center justify-center"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {isRewriting && (
                        <div className="absolute inset-0 bg-white/80 dark:bg-slate-800/80 rounded-xl flex items-center justify-center">
                          <Loader2 className="w-5 h-5 animate-spin text-indigo-600 dark:text-indigo-400" />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 底部功能列 */}
                <div className="flex items-center justify-between px-4 py-3 bg-slate-50/50 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-800 z-10">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {versions.length > 0 ? `字數：${versions[activeVersionIdx].content.length} 字` : '尚未生成內容'}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCheckTone}
                      disabled={versions.length === 0 || isCheckingTone}
                      className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 disabled:opacity-50 disabled:pointer-events-none px-3 py-1.5 rounded-lg shadow-sm transition-all flex items-center gap-1.5 font-medium active:scale-95 text-sm"
                      title="AI 語氣檢測"
                    >
                      {isCheckingTone ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
                      <span>語氣檢測</span>
                    </button>
                    <button
                      onClick={() => handleCopy(versions.length > 0 ? versions[activeVersionIdx].content : '')}
                      disabled={versions.length === 0}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 disabled:pointer-events-none px-3 py-1.5 rounded-lg shadow-sm transition-all flex items-center gap-1.5 font-medium active:scale-95 text-sm"
                      title="一鍵複製"
                    >
                      <Copy className="w-4 h-4" />
                      <span>複製此版本</span>
                    </button>
                  </div>
                </div>

                {/* 引用素材回指（忠實生成可查證）：這一版文案根據哪幾顆素材，點開核對原文與出處 */}
                {versions.length > 0 && (versions[activeVersionIdx]?.citations?.length ?? 0) > 0 && (
                  <div className="bg-sky-50/70 dark:bg-sky-900/20 px-4 py-3 border-t border-sky-100 dark:border-sky-800/50 z-10">
                    <p className="text-xs font-bold text-sky-700 dark:text-sky-400 mb-1.5 flex items-center gap-1">
                      <BookOpen className="w-3.5 h-3.5" /> 此版本引用的素材（點擊核對原文出處）：
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {versions[activeVersionIdx].citations!.map(mid => {
                        const found = generationMaterials.find(g => g.mid === mid);
                        const label = mid === 'M0' ? 'M0 · 編輯補充' : found
                          ? `${mid} · ${MATERIAL_TYPES.find(t => t.id === found.material.type)?.name || ''} · ${found.material.sourceLocation}`
                          : mid;
                        return (
                          <button key={mid}
                            onClick={() => setExpandedCitation(expandedCitation === mid ? null : mid)}
                            className={`text-xs font-medium px-2 py-0.5 rounded-md border transition-colors ${
                              expandedCitation === mid
                                ? 'bg-sky-600 text-white border-sky-600'
                                : 'text-sky-700 dark:text-sky-300 bg-sky-100 dark:bg-sky-900/40 border-sky-200 dark:border-sky-800/50 hover:border-sky-400'
                            }`}>
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    {expandedCitation && (
                      <div className="mt-2 p-3 rounded-lg bg-white dark:bg-slate-800 border border-sky-200 dark:border-sky-800 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                        {expandedCitation === 'M0'
                          ? (rawMaterial.trim() || '（本次的臨時補充素材）')
                          : (generationMaterials.find(g => g.mid === expandedCitation)?.material.text || '（找不到對應素材，可能已被刪除）')}
                        {expandedCitation !== 'M0' && (
                          <div className="mt-1.5 text-[11px] text-slate-400">
                            出處：{generationMaterials.find(g => g.mid === expandedCitation)?.material.sourceLocation || '—'}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 去 AI 化：殘留違禁詞警示 */}
                {aiPhraseHits.length > 0 && (
                  <div className="bg-rose-50 dark:bg-rose-900/20 px-4 py-3 border-t border-rose-100 dark:border-rose-800/50 animate-in fade-in slide-in-from-bottom-2 z-10">
                    <div className="flex items-start gap-2">
                      <span className="text-rose-500 text-sm mt-0.5">⚠️</span>
                      <div className="flex-1">
                        <p className="text-xs font-bold text-rose-600 dark:text-rose-400 mb-1.5">偵測到 {aiPhraseHits.length} 個 AI 味／公關腔詞彙，建議手動改寫：</p>
                        <div className="flex flex-wrap gap-1.5">
                          {aiPhraseHits.map((w, i) => (
                            <span key={i} className="text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-100 dark:bg-rose-900/40 px-2 py-0.5 rounded-md border border-rose-200 dark:border-rose-800/50">{w}</span>
                          ))}
                        </div>
                      </div>
                      <button onClick={() => setAiPhraseHits([])} className="text-rose-400 hover:text-rose-600 dark:hover:text-rose-200">×</button>
                    </div>
                  </div>
                )}

                {/* 語氣檢測結果區塊 */}
                {toneCheckResult && (
                  <div className="bg-indigo-50/50 dark:bg-indigo-900/20 p-4 border-t border-indigo-100 dark:border-indigo-800/50 animate-in fade-in slide-in-from-bottom-2 z-10">
                    <div className="flex items-start gap-4">
                      <div className="flex flex-col items-center justify-center bg-white dark:bg-slate-800 rounded-lg p-3 shadow-sm border border-indigo-100 dark:border-indigo-800/50 min-w-[80px]">
                        <span className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1">人味指數</span>
                        <div className="flex items-baseline gap-1">
                          <span className={`text-2xl font-black ${
                            toneCheckResult.score >= 80 ? 'text-emerald-500' : 
                            toneCheckResult.score >= 60 ? 'text-amber-500' : 'text-red-500'
                          }`}>
                            {toneCheckResult.score}
                          </span>
                          <span className="text-xs text-slate-400">/100</span>
                        </div>
                      </div>
                      <div className="flex-1">
                        <p className="text-sm text-slate-700 dark:text-slate-300 mb-2 font-medium">
                          <span className="mr-2">💡</span>{toneCheckResult.analysis}
                        </p>
                        {toneCheckResult.suggestions.length > 0 && (
                          <ul className="text-sm text-slate-600 dark:text-slate-400 space-y-1 list-disc list-inside ml-1">
                            {toneCheckResult.suggestions.map((sug, i) => (
                              <li key={i}>{sug}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <button 
                        onClick={() => setToneCheckResult(null)}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                )}

                {/* Hashtags 區塊 */}
                {hashtags.length > 0 && (
                  <div className="bg-slate-50 dark:bg-slate-800/50 p-4 border-t border-slate-200 dark:border-slate-800 z-10">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1"><Hash className="w-3 h-3"/> 推薦 Hashtags</span>
                      <button 
                        onClick={() => handleCopy(hashtags.join(' '))}
                        className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3"/> 複製全部標籤
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {hashtags.map((tag, i) => (
                        <span key={i} className="text-sm text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 px-2 py-1 rounded-md border border-indigo-100 dark:border-indigo-800/50">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* 頁籤：共用書庫（一次建檔、重複使用；AI 只依素材生成） */}
        {/* ========================================================================= */}
        {activeTab === 'books' && (
          <div className="animate-in fade-in">
            {user
              ? <BookLibrary uid={user.uid} showToast={showToast} />
              : <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center text-slate-400">請先登入 Google 帳號，才能使用共用書庫。</div>}
          </div>
        )}

        {/* ========================================================================= */}
        {/* 頁籤 2：爆紅範本庫 */}
        {/* ========================================================================= */}
        {activeTab === 'library' && (
          <div className="flex flex-col gap-6 animate-in fade-in">
            {/* 新增範本區 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-amber-200 dark:border-amber-800/50 overflow-hidden">
              <div className="bg-amber-50 dark:bg-amber-900/20 px-5 py-4 border-b border-amber-200 dark:border-amber-800/50">
                <h2 className="text-base font-bold text-amber-800 dark:text-amber-500 flex items-center gap-2">
                  <Plus className="w-5 h-5" />
                  新增爆紅範本 (AI 自動分類)
                </h2>
                <p className="text-sm text-amber-700/80 dark:text-amber-500/70 mt-1">貼上你看到的優質貼文，AI 會自動幫你分析標題與分類並存入資料庫。</p>
              </div>
              <div className="p-5 flex flex-col gap-4">
                <textarea
                  value={newTemplateText}
                  onChange={(e) => setNewTemplateText(e.target.value)}
                  placeholder="在此貼上爆紅貼文內容..."
                  className="w-full h-32 p-4 rounded-xl border border-slate-200 dark:border-slate-700 resize-none focus:outline-none focus:ring-2 focus:ring-amber-500/50 text-slate-700 dark:text-slate-200 text-sm bg-slate-50 dark:bg-slate-800"
                />
                <button
                  onClick={handleAddTemplate}
                  disabled={isAnalyzing || !newTemplateText.trim()}
                  className="self-end bg-amber-500 hover:bg-amber-600 disabled:bg-amber-300 dark:disabled:bg-amber-800 text-white font-medium py-2.5 px-6 rounded-xl shadow-sm transition-all flex items-center gap-2"
                >
                  {isAnalyzing ? (
                    <><Loader2 className="w-4 h-4 animate-spin" /> 分析中...</>
                  ) : (
                    <><Sparkles className="w-4 h-4" /> 分析並儲存</>
                  )}
                </button>
              </div>
            </div>

            {/* 範本列表區 */}
            <div className="space-y-8">
              {Object.keys(groupedTemplates).length === 0 ? (
                <div className="text-center py-12 text-slate-400 dark:text-slate-600">
                  <LayoutTemplate className="w-12 h-12 mx-auto mb-3 opacity-20" />
                  <p>目前還沒有儲存任何範本喔！</p>
                </div>
              ) : (
                Object.entries(groupedTemplates).map(([category, items]: [string, Template[]]) => (
                  <div key={category} className="space-y-4">
                    <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                      <Tag className="w-5 h-5 text-indigo-500" />
                      {category}
                      <span className="text-sm font-normal text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">{items.length}</span>
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {items.map(template => (
                        <div key={template.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-sm hover:shadow-md transition-shadow flex flex-col gap-3 group">
                          <div className="flex justify-between items-start gap-2">
                            <h4 className="font-bold text-slate-800 dark:text-slate-200 line-clamp-1">{template.title}</h4>
                            <button 
                              onClick={() => handleDeleteTemplate(template.id)}
                              className="text-slate-300 dark:text-slate-600 hover:text-red-500 dark:hover:text-red-400 transition-colors p-1"
                              title="刪除範本"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-400 line-clamp-4 flex-1 whitespace-pre-wrap bg-slate-50 dark:bg-slate-800/50 p-3 rounded-lg border border-slate-100 dark:border-slate-800">
                            {template.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* 頁籤 3：歷史紀錄 */}
        {/* ========================================================================= */}
        {activeTab === 'history' && (
          <div className="flex flex-col gap-6 animate-in fade-in">
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="bg-emerald-50 dark:bg-emerald-900/20 px-5 py-4 border-b border-emerald-200 dark:border-emerald-800/50 flex justify-between items-center">
                <div>
                  <h2 className="text-base font-bold text-emerald-800 dark:text-emerald-500 flex items-center gap-2">
                    <History className="w-5 h-5" />
                    生成歷史紀錄
                  </h2>
                  <p className="text-sm text-emerald-700/80 dark:text-emerald-500/70 mt-1">自動保留最近 30 筆的生成結果，隨時找回靈感。</p>
                </div>
                <button 
                  onClick={() => {
                    // We'll use a custom modal instead of window.confirm
                    const modal = document.createElement('div');
                    modal.className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in';
                    modal.innerHTML = `
                      <div class="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-xl max-w-sm w-full mx-4 animate-in zoom-in-95 border border-slate-200 dark:border-slate-800">
                        <h3 class="text-lg font-bold text-slate-900 dark:text-white mb-2">清空歷史紀錄</h3>
                        <p class="text-sm text-slate-500 dark:text-slate-400 mb-6">確定要清空所有歷史紀錄嗎？此動作無法復原。</p>
                        <div class="flex justify-end gap-3">
                          <button id="cancel-btn" class="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors">取消</button>
                          <button id="confirm-btn" class="px-4 py-2 text-sm font-medium text-white bg-red-500 hover:bg-red-600 rounded-lg transition-colors">確定清空</button>
                        </div>
                      </div>
                    `;
                    document.body.appendChild(modal);
                    
                    document.getElementById('cancel-btn')?.addEventListener('click', () => {
                      modal.remove();
                    });
                    
                    document.getElementById('confirm-btn')?.addEventListener('click', async () => {
                      try {
                        const promises = history.map(item => deleteDoc(doc(db, 'history', item.id)));
                        await Promise.all(promises);
                        modal.remove();
                        showToast('歷史紀錄已清空');
                      } catch (error) {
                        handleFirestoreError(error, OperationType.DELETE, 'history');
                        modal.remove();
                      }
                    });
                  }}
                  className="text-sm text-red-500 hover:text-red-600 dark:text-red-400 dark:hover:text-red-300 font-medium px-3 py-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                >
                  清空紀錄
                </button>
              </div>
              
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {history.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 dark:text-slate-600">
                    <History className="w-12 h-12 mx-auto mb-3 opacity-20" />
                    <p>目前還沒有任何生成紀錄喔！</p>
                  </div>
                ) : (
                  history.map((item) => (
                    <div key={item.id} className="p-5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex flex-col md:flex-row gap-4 items-start">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-2">
                          <span className="text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-2 py-1 rounded-md">
                            {new Date(item.timestamp).toLocaleString()}
                          </span>
                          {item.audienceStage && (
                            <span className="text-xs font-medium bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 px-2 py-1 rounded-md">
                              {item.audienceStage}
                            </span>
                          )}
                          {item.persona && (
                            <span className="text-xs font-medium bg-purple-50 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 px-2 py-1 rounded-md">
                              {item.persona}
                            </span>
                          )}
                          <span className="text-xs font-medium bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 px-2 py-1 rounded-md">
                            {item.platform}
                          </span>
                        </div>
                        <p className="text-sm text-slate-800 dark:text-slate-200 font-medium line-clamp-1 mb-1">
                          {item.input}
                        </p>
                        <p className="text-sm text-slate-500 dark:text-slate-400 line-clamp-2">
                          結果：{item.versions?.[0]?.content || '無內容'}
                        </p>
                      </div>
                      <button
                        onClick={() => restoreHistory(item)}
                        className="shrink-0 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600 text-slate-700 dark:text-slate-200 px-4 py-2 rounded-xl shadow-sm transition-all text-sm font-medium flex items-center gap-2"
                      >
                        <Copy className="w-4 h-4" />
                        載入此紀錄
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

      </main>

      {/* 風格學習 Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl w-full max-w-2xl flex flex-col max-h-[90vh] animate-in zoom-in-95 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="bg-indigo-100 dark:bg-indigo-900/30 p-2 rounded-lg">
                  <Wand2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                </div>
                <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">讓 AI 學習我的風格</h3>
              </div>
              <button 
                onClick={() => setShowProfileModal(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-5 overflow-y-auto flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-slate-700 dark:text-slate-300">設定檔名稱</label>
                <input 
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="例如：Alice 的 IG 日常、官方促銷帳號..."
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              
              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>貼上 3~5 篇你最滿意的歷史貼文</span>
                  <span className="text-xs font-normal text-slate-500">AI 將自動分析你的語氣與人設</span>
                </label>
                <textarea 
                  value={styleAnalysisInput}
                  onChange={(e) => setStyleAnalysisInput(e.target.value)}
                  placeholder="請在此貼上你的文章內容，每篇文章可以用分隔線分開..."
                  className="w-full h-48 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
                />
              </div>
            </div>
            
            <div className="p-5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <button 
                onClick={() => setShowProfileModal(false)}
                className="px-5 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
              >
                取消
              </button>
              <button 
                onClick={handleAnalyzeStyle}
                disabled={isAnalyzingStyle || !styleAnalysisInput.trim() || !newProfileName.trim()}
                className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors shadow-sm"
              >
                {isAnalyzingStyle ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /> 分析學習中...</>
                ) : (
                  <><Sparkles className="w-4 h-4" /> 開始分析並儲存</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* API Key Modal */}
      {showApiKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl w-full max-w-lg flex flex-col animate-in zoom-in-95 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="bg-indigo-100 dark:bg-indigo-500/20 p-2 rounded-lg">
                  <Settings className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">設定 Gemini API Key</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">目前金鑰僅會儲存在您的瀏覽器</p>
                </div>
              </div>
              {localStorage.getItem('gemini_api_key') && (
                <button onClick={() => setShowApiKeyModal(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  您的 Gemini API Key
                </label>
                <input 
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    setApiKeyError('');
                  }}
                  placeholder={localApiKey ? "***************************************" : "AIzaSy..."}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {apiKeyError && <p className="text-rose-500 text-xs mt-2">{apiKeyError}</p>}
                <p className="text-slate-500 dark:text-slate-400 text-xs mt-2 leading-relaxed">
                  請至 <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-indigo-600 dark:text-indigo-400 hover:underline">Google AI Studio</a> 建立一組 API 金鑰。格式必須以 <code>AIza</code> 開頭。
                </p>
              </div>
            </div>
            <div className="p-5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              {localStorage.getItem('gemini_api_key') && (
                <button 
                  onClick={() => setShowApiKeyModal(false)}
                  className="px-5 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
                >
                  取消
                </button>
              )}
              <button 
                onClick={handleSaveApiKey}
                className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors shadow-sm"
              >
                <Check className="w-4 h-4" /> 儲存設定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 系統設定 Modal */}
      {showSettingsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl w-full max-w-lg flex flex-col animate-in zoom-in-95 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="bg-slate-100 dark:bg-slate-800 p-2 rounded-lg">
                  <Settings className="w-5 h-5 text-slate-600 dark:text-slate-300" />
                </div>
                <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">系統設定</h3>
              </div>
              <button 
                onClick={() => setShowSettingsModal(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-5 flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-bold text-slate-700 dark:text-slate-300">Google 試算表 Web App URL (選填)</label>
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">
                  綁定後，每次生成的文案都會自動記錄到你的 Google 試算表中，方便團隊共編與留存。
                </p>
                <input 
                  type="text"
                  value={googleSheetUrl}
                  onChange={(e) => setGoogleSheetUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/..."
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>
            
            <div className="p-5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <button 
                onClick={() => setShowSettingsModal(false)}
                className="px-5 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
              >
                取消
              </button>
              <button 
                onClick={handleSaveSettings}
                className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors shadow-sm"
              >
                儲存設定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast 提示 */}
      {toastMessage && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 px-6 py-3 rounded-full shadow-2xl flex items-center gap-2 animate-in fade-in slide-in-from-bottom-8 z-50">
          <Check className="w-4 h-4 text-emerald-400 dark:text-emerald-600" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
