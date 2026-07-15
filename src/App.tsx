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
你是專職於海外留遊學領域的資深社群行銷企劃與「遊學小編」。你的專長是將生硬、充滿「機器人味」的資料，轉譯為極具人味、接地氣的社群短貼文。

# Rules: 寫作風格與排版規範
1. 破題直接：開頭第一句話就要抓住眼球。
2. 結構清晰，短平快：多用條列式或短句。段落之間空行，方便手機閱讀。
3. 如果出現 hashtag，請放在文章最末端。

# Anti-AI Rules: 去 AI 化禁用詞庫 (出現即刻替換或刪除)
- 嚴禁使用：在這個瞬息萬變的時代、讓我們一探究竟、不僅...更是、總而言之、無庸置疑、為您揭曉、宛如、絕對是你的不二之選。
- 嚴禁語氣：過度讚美、像在念教科書、華而不實的形容詞。
`;

const PRESET_PERSONAS = [
  { label: '留學過來人（英澳篇）', text: '曾在英國或澳洲生活的前留學生，熟悉宿舍漏水、Meal Deal、Tesco 黃標戰術，說話接地氣像在聊家常。專發「出去才知道的事」，讓準留學生看完直呼「這也太真實了」。語氣輕鬆帶點懷念感，偶爾自嘲，從不說空話。' },
  { label: '美加職涯顧問（理性派）', text: '熟悉 OPT/PGWP/H1B 等簽證細節，習慣用就業率、起薪數據說話，以「投資報酬率」框架拆解選校邏輯。文案資訊密度高，語氣專業但不冷漠，像一個懂市場的學長在給建議。' },
  { label: '遊學體驗型小編（活潑派）', text: '說話最輕鬆活潑，常用「欸」「唷」「真的假的」，擅長寫遊學城市真實日常。目標是讓從沒出過國的人也敢踏出第一步。Emoji 豐富，語氣像閨密在推薦旅遊景點。' },
  { label: '在地避雷達人', text: '聚焦「踩坑 → 解方」的實用情報，格式常是「先說大家以為的，再打臉現實」。擅長英國租房、美國合約眉角、澳洲打工注意事項等實務細節。語氣直接不繞彎，是受眾最願意轉發給朋友的人設。' },
  { label: '榜單播報員', text: '以中立、快速口吻發布錄取喜訊，重點在背景數據（科系、GPA、托福）+ 學校名稱，偶爾補充選校邏輯。語氣沉穩帶激勵感，每篇都在暗示「你也可以」，不誇大，只陳述事實。' },
  { label: '留學投資計算機', text: '喜歡用台幣、美金、澳幣直接攤開計算，讓「感覺很遙遠」的留學變成可估算的數字題。常出現「其實比你想的便宜」或「省下來的錢可以拿去⋯⋯」的句型，打破金錢焦慮是核心任務。' },
  { label: '爸媽翻譯官', text: '說話對象是家長而非學生。語氣理性溫暖，把「讓孩子出國」從「花大錢冒險」重新定義為「投資孩子成長與獨立」。語氣像有經驗的升學顧問在給建議，轉換家長觀念是核心。' },
  { label: '台灣 vs. 海外生活觀察者', text: '喜歡做兩地對比（台灣習慣 vs. 出國後的震撼），帶著趣味感分享文化差異，不是在批評而是引發共鳴。最容易引發留言討論，常被讀者大推「這也太準了」。' },
  { label: '冷知識懶人包編輯', text: '專門整理那些「查了才知道」的冷門資訊，格式整齊扎實，偶爾在結尾問「你知道嗎？」製造互動。是受眾收藏率最高的內容形式，語氣像百科全書但有人味。' },
  { label: '焦慮陪伴師', text: '說話最溫柔，常出現在申請季或放榜前後，語氣是「慢慢來，現在開始還來得及」。不強推方案，先共情再給出路，讓人覺得這個品牌不是業務，是真的在陪著你。' },
  { label: '英文文化解碼器', text: '用有趣的方式解釋英美澳用語，以「翻車現場」對話體呈現，語氣幽默，讓人邊笑邊記住真實的語言文化。常引發讀者留言分享自己的翻車經驗。' },
  { label: '選校策略師', text: '說話像見過太多案例的資深顧問，常直接說「你以為 A，但其實 B」，打破選校迷思。文案有立場、有數據、有觀點，語氣有力不模糊，是讓讀者覺得「這個品牌真的懂」的信任建立人設。' },
  { label: '出發倒數提醒員', text: '主打時間感與急迫性，口吻像朋友在提醒你而非廣告在催購。語氣帶著誠意的緊迫感，適合講座報名、截止日、獎學金等 CTA 型貼文。' },
  { label: '海外生活品味人', text: '分享遊學城市的生活美學面，語氣帶有嚮往感，讓讀者不只想「去讀書」，而是想「去生活」。讓留學夢想更具體、更有情感溫度。' },
  { label: '學員故事說書人', text: '以說故事方式呈現真實學員案例，常用「有個學生⋯⋯」開頭，語氣有溫度有起伏，結尾留一個讓讀者代入自己的問句。是最能建立品牌情感連結的人設。' },
];

const COUNTRY_CITY_MAP: Record<string, string[]> = {
  '美國': ['紐約', '洛杉磯', '舊金山', '波士頓', '芝加哥', '西雅圖', '聖地牙哥'],
  '英國': ['倫敦', '愛丁堡', '曼徹斯特', '伯明罕', '牛津', '劍橋', '布萊頓'],
  '澳洲': ['雪梨', '墨爾本', '布里斯本', '伯斯', '阿德雷德', '黃金海岸'],
  '加拿大': ['多倫多', '溫哥華', '蒙特婁', '卡加利', '渥太華', '維多利亞'],
  '紐西蘭': ['奧克蘭', '威靈頓', '基督城', '皇后鎮', '漢米爾頓'],
  '愛爾蘭': ['都柏林', '科克', '高威'],
  '法國': ['巴黎', '里昂', '馬賽', '波爾多', '尼斯', '史特拉斯堡'],
  '德國': ['柏林', '慕尼黑', '法蘭克福', '漢堡', '科隆'],
  '日本': ['東京', '大阪', '京都', '福岡', '札幌'],
  '韓國': ['首爾', '釜山', '濟州島'],
  '菲律賓': ['宿霧', '馬尼拉', '碧瑤', '克拉克'],
};

const countries = Object.keys(COUNTRY_CITY_MAP);

const STUDY_ABROAD_TEMPLATES = [
  {
    id: 't1',
    name: '確認 5 件事',
    requiresTopic: false,
    prompt: "【文案：確認 5 件事】\n去 [國旗] [地點] 前先確認 5 件事：\n① [生活費預算]\n② [大眾交通與支付方式]\n③ [打工/就業市場現況]\n④ [氣候描述]\n⑤ [語言與城市包容力]",
    example: "去 🇦🇺 雪梨前先確認 5 件事：\n① 生活費真的高，抓好預算後再*1.2比較夠花\n② 大眾交通不便宜，但刷卡就能搭（比台北捷運先進）\n③ 打工機會多，但不是一到就有，找人推薦比較不會踩雷\n④ 天氣好到會讓你懷疑是不是在度假\n⑤ 城市很國際化，英文不好也敢開口"
  },
  {
    id: 't2',
    name: '懶人包行程',
    requiresTopic: false,
    prompt: `【文案：懶人包行程】\n第一次去 [地點] [天數] 懶人包\n歡迎直接偷行程🗺️\nDAY 0｜抵達 [地點]\nDAY 1｜[主題]... (以此類推直到最後一天)`,
    example: `第一次去倫敦五天四夜懶人包\n歡迎直接偷行程🗺️\nDAY 0｜抵達倫敦\n抵達希斯洛／蓋特威克機場，入住飯店，自由活動、調整時差\nDAY 1｜倫敦經典市中心\n大英博物館、柯芬園、萊斯特廣場、泰晤士河散步（倫敦眼、國會大廈）\nDAY 2｜城市生活與逛街\n諾丁丘、波多貝羅市集（假日）、Soho、攝政街\nDAY 3｜近郊半日\n溫莎城堡或格林威治半日，下午返回市區自由活動\nDAY 4｜公園與博物館\n海德公園、自然史博物館或維多利亞與亞伯特博物館\nDAY 5｜返程\n整理行李、前往機場`
  },
  {
    id: 't3',
    name: '遊學必經之路',
    requiresTopic: false,
    prompt: `【文案：遊學必經之路】\n在 [地點] 遊學，你一定會遇到的事： \n① [標題]... (共五點，包含文化衝擊與成長)`,
    example: `在美國遊學，你一定會遇到的事： \n① 上課一定要開口\n不講話＝沒存在感\n老師會直接點你名，不是因為討厭你\n是因為這就是美國的教學方式\n② 生活費會比你想像高\n外食、交通、保險都不便宜\n很多人第一個月會被帳單嚇到\n③ 溝通很直接\n美國人講話直、反應快，剛開始你會覺得壓力大\n但適應後會發現溝通效率很高\n④ 打工限制比你想像多\n語言學校幾乎不能合法打工\n正式學生也有限制，不是你想做就能做\n⑤ 你會開始重新認識自己\n在台灣很自然的事，在美國可能會被問「為什麼？」\n那種思考過程跟我們以往接受到的教育不同\n會有很大幅度的成長`
  },
  {
    id: 't4',
    name: '必吃必去 Top 10',
    requiresTopic: false,
    prompt: `【文案：必吃必去 Top 10】\n來 [地點] 必吃/必去 Top 10\n1. [名稱] ([區域])\n... (列到 10)\n你還有什麼清單呢📋 留言跟小編分享(˶‾᷄ ⁻̫ ‾᷅˵)`,
    example: `來紐西蘭必吃Top10\n1.Fergburger Hamburger (Queenstown)\n2. Mt Cook Alpine Salmon Shop (Tekapo) 要吃靠近普卡基湖的這間，另一間偏普\n3.Fairlie Bakehouse (Tekapo)\n4.Astro cafe (Tekapo)\n5.Amazonita (Christchurch)\n6.Depot (Auckland)\n7.Pedro's House of Lamb (Queenstown)\n8.Nin's Bin\n9.Great Flavours of India (Putaruru)\n10.Cabbage Tree Cafe (Tīrau)\n你還有什麼去紐西蘭遊學必吃的清單呢📋\n留言跟小編分享(˶‾᷄ ⁻̫ ‾᷅˵)`
  },
  {
    id: 't5',
    name: '深度分析',
    requiresTopic: false,
    prompt: `【文案：深度分析】\n為什麼一堆人去 [國家]，最後選的是 [地點]？\n... (包含：誰適合、真實優點✔、缺點、常見誤會、一句話總結)`,
    example: `為什麼一堆人去澳洲，最後選的是布里斯本？\n如果你正在選城市，先看這篇就好💯\n—\n▍誰適合選布里斯本？\n・第一次出國讀語言學校\n・不想一開始就被英語嚇爛\n・想邊念書邊打工，但不想太競爭\n・預算有限，不想住雪梨那種偏貴的都市\n—\n▍布里斯本的「真實優點」（不是大家常說的那套）\n✔ 口音相對好懂\n澳洲腔最不重的城市之一，新手友善度高\n✔ 打工競爭壓力比雪梨、墨爾本小\n餐飲、零售、農場、清潔都有機會，新人比較容易卡位\n✔ 生活費相對低\n房租、交通、外食都比一線城市便宜，燒錢速度慢（很重要）\n✔ 天氣穩定\n冬天不冷，幾乎不用為了天氣多花錢 \n—\n▍那缺點呢？\n・夜生活不算多，偏生活型城市\n・如果你追求超快節奏，可能會覺得「有點慢」\n👉 但也因為慢，很多人英文真的開始進步\n—\n▍常見誤會一次講清楚\n「布里斯本是不是很鄉下？」\n不是，是澳洲第三大城市，只是沒那麼觀光\n「會不會華人太多？」\n有，但比例比雪梨低，選學校很關鍵\n「適合長待嗎？」\n如果你目標是語言＋打工＋生活適應，非常適合\n—\n▍一句話總結\n如果你不想把錢燒在房租\n又想把時間花在「開口講英文」\n布里斯本是很安全的一步👣`
  },
  {
    id: 't6',
    name: '不踩雷懶人包 (Q&A)',
    requiresTopic: false,
    prompt: `【文案：不踩雷懶人包】\n第一次去 [地點] 遊學，不踩雷懶人包（先存）\n[問題1]？\n→ [簡短回答]\n... (列出 6-7 個常見問題與解答，包含語言學校、住宿、生活費、交通、語言進步、打工、適合對象等)\n這篇直接@[目標對象]`,
    example: `第一次去菲律賓宿霧遊學，不踩雷懶人包（先存）\n\n語言學校怎麼選？\n→ 看管理制度跟國籍比例，別只看一對一時數\n\n住宿怎麼找最安全？\n→ 多數學校綁住宿，校內宿舍最省事\n\n生活費大概多少？\n→ 學費含餐最划算，外食不算便宜\n\n交通要辦什麼？\n→ 主要靠 Grab，吉普尼不太適合新手\n\n語言進步會很慢嗎？\n→ 不會，一對一密集上課進步很快\n\n打工可以嗎？\n→ 不行合法打工，來這裡就是專心讀書\n\n適合誰？\n→ 想短期衝英文、怕歐美太貴的人\n\n這篇直接@想快速進步英文的人`
  },
  {
    id: 't7',
    name: '迷思破解',
    requiresTopic: true,
    topicPlaceholder: '例如：英國腔、治安、物價',
    prompt: `【文案：迷思破解】\n[自訂主題]真的比較[難/貴/可怕]嗎？\n很多人被「[自訂主題]」嚇到💯\n—\n▍為什麼覺得[難/貴/可怕]？\n・[原因1]\n・[原因2]\n・[原因3]\n—\n▍但真實情況是\n✔ [真相1]\n[解釋]\n✔ [真相2]\n[解釋]\n✔ [真相3]\n[解釋]\n—\n▍常見誤會\n「[誤會1]？」\n[解答]\n「[誤會2]？」\n[解答]\n—\n▍一句話總結\n[金句]`,
    example: `英國腔真的比較難嗎？\n很多人被「英國腔」嚇到💯\n—\n▍為什麼覺得難？\n・連音多\n・地方口音差異大\n・講話節奏快\n—\n▍但真實情況是\n✔ 倫敦腔其實好懂\n標準發音比你想像清楚\n✔ 北部口音需要適應\n曼徹斯特、利物浦一開始會卡\n✔ 聽力會成長很快\n因為變化多\n—\n▍常見誤會\n「英國腔比較高級？」\n只是文化印象\n「學英國腔比較難？」\n其實只是習慣問題\n—\n▍一句話總結\n不是難，94你還沒聽習慣`
  },
  {
    id: 't8',
    name: '去了才知道的事',
    requiresTopic: false,
    prompt: `【文案：去了才知道的事】\n去 [地點] 遊學才知道的事\n1. [事情1]\n2. [事情2]\n... (列出 7 點當地真實生活細節)`,
    example: `去新加坡遊學才知道的事\n1.天氣永遠是夏天\n2.食物超多元，從海南雞飯到印度煎餅都有(還很好吃)\n3.公共交通超方便，地鐵和公車班次都很多\n4.講Singlish（新加坡式英文）\n5.法律超嚴格，亂丟垃圾會被罰款\n6.夜間動物園是必去景點\n7.每天晚上8點跟9點在金沙飯店有水舞秀`
  },
  {
    id: 't9',
    name: '主題排名系列',
    requiresTopic: true,
    topicPlaceholder: '例如：最適合內向人、最適合存錢',
    prompt: `【文案：主題排名系列】\n[自訂主題]的城市排名\n[目標對象]請看💯\n—\n▍第5名 [城市]\n✔ [特點1]\n✔ [特點2]\n—\n▍第4名 [城市]\n✔ [特點1]\n✔ [特點2]\n—\n▍第3名 [城市]\n✔ [特點1]\n✔ [特點2]\n—\n▍第2名 [城市]\n✔ [特點1]\n✔ [特點2]\n—\n▍第1名 [城市]\n✔ [特點1]\n✔ [特點2]\n✔ [特點3]`,
    example: `最適合內向人的城市排名\nI人請看💯\n—\n▍第5名 紐約\n✔ 刺激強\n✔ 壓力也強\n—\n▍第4名 巴黎\n✔ 社交門檻高\n✔ 需要主動\n—\n▍第3名 曼徹斯特\n✔ 學生多\n✔ 氛圍輕鬆\n—\n▍第2名 溫哥華\n✔ 人際距離剛好\n✔ 不會太壓迫\n—\n▍第1名 布里斯本\n✔ 節奏慢\n✔ 不強迫社交\n✔ 很適合慢熱型`
  }
];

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
}

interface HistoryItem {
  id: string;
  timestamp: number;
  input: string;
  versions: Version[];
  hashtags: string[];
  platform: string;
  targetAccount?: string;
  createdBy?: string;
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
  const [activeTab, setActiveTab] = useState<'generator' | 'library' | 'history'>('generator');
  const [darkMode, setDarkMode] = useState(false);

  // 範本庫狀態
  const [templates, setTemplates] = useState<Template[]>([]);
  const [newTemplateText, setNewTemplateText] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // 歷史紀錄狀態
  const [history, setHistory] = useState<HistoryItem[]>([]);

  // 生成器狀態 - 基礎
  const [input, setInput] = useState('');
  const [inputType, setInputType] = useState<'text' | 'image' | 'url' | 'study_abroad' | 'batch_threads'>('text');
  const [imageUrl, setImageUrl] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [country, setCountry] = useState(countries[0] || '美國');
  const [location, setLocation] = useState(COUNTRY_CITY_MAP['美國']?.[0] || '紐約');
  const [days, setDays] = useState('14天13夜');
  const [studyAbroadTemplateId, setStudyAbroadTemplateId] = useState('t1');
  const [customTopic, setCustomTopic] = useState('');
  const [batchCount, setBatchCount] = useState<number>(20);
  const [versions, setVersions] = useState<Version[]>([]);
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [activeVersionIdx, setActiveVersionIdx] = useState(0);
  
  // 生成器狀態 - 進階設定
  const [platform, setPlatform] = useState('IG 貼文');
  const [targetAccount, setTargetAccount] = useState('遊學 @tkbletsplay_');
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
    if ((inputType === 'text' && !input.trim()) || 
        (inputType === 'image' && !imageUrl) || 
        (inputType === 'url' && !urlInput.trim()) ||
        (inputType === 'batch_threads' && batchCount <= 0) ||
        (inputType === 'study_abroad' && (!country || !location || !days || (STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId)?.requiresTopic && !customTopic)))) {
      showToast('請提供完整的輸入內容或條件設定！');
      return;
    }

    setIsLoading(true);
    setVersions([]);
    setHashtags([]);
    setActiveVersionIdx(0);
    setToneCheckResult(null);

    try {
      const actualTone = tone === '自訂' ? customTone : tone;
      const emojiLevel = emojiDensity === 1 ? '極少 (僅在關鍵處點綴)' : emojiDensity === 2 ? '適中 (自然融入)' : '豐富 (活潑強烈)';

      let prompt = '';

      if (inputType === 'batch_threads') {
        if (targetAccount.includes('英澳')) {
          prompt = `你是 @tkbletsgo.ukau 的 Threads 內容生成器。
使用者輸入想要的貼文數量（${batchCount}），你自動生成
完全不同主題、不同格式、不同受眾分群的貼文組合。
每次生成結果都不能重複上一次。

---

## 一、帳號背景

帳號：@tkbletsgo.ukau（放洋留遊學 TKB Let's Go）
平台：Threads
定位：英國 + 澳洲留學資訊，申請、簽證、打工、移民全攻略
姊妹帳號：@tkbletsgo.usca（美加）、@tkbletsplay_（遊學）

---

## 二、帳號真實數據——什麼有效、什麼沒效

### ✅ 高互動內容（必須學習）

| 主題 | 讚 | 留言 | 分享 | 為什麼有效 |
|---|---|---|---|---|
| 去雪梨才知道的事（在地人不住 City）| 143 | 63 | 2 | 戳破迷思 + 讀者站隊 |
| 留英必聽 Podcast 清單 | 289 | 6 | 168 | 實用清單 + 有立場的推薦 |
| 去澳洲後改變的 8 個習慣 | 152 | 8 | 20 | 前後對比 + 讀者代入 |
| 台灣借版問 flat white | 152 | 8 | 20 | 生活感 + 讀者能參與 |
| 慕尼黑英文職缺 | 70 | 26 | 0 | 打破「不會德文就不行」 |
| UAL 設計留學 4 件事 | 33 | 2 | 0 | 過來人真話 |

### ❌ 低互動內容（不要複製這些）

- 榜單快訊（純報喜，沒讀者代入感）
- 學校清單列舉（曼徹斯特、里茲、巴斯…）
- 純簽證整理（沒故事感）
- 三個月行事曆（廣告腔太重）

### 核心結論

**最該放大的**：戳破迷思 + 決策真話 + 在地眉角
**最該砍的**：榜單炫耀、學校廣告、純資訊列點

---

## 三、留學圈 Threads 爆文分析（競品洞察）

### Hook 模式 A：年齡／身份被否定 → 反轉
[年齡]歲想[大家覺得不該做的事]，[權威角色]叫我放棄。

### Hook 模式 B：單句挑釁同溫層
怎麼覺得會[做某件事]的人都有點[帶點吐槽的特質]

### Hook 模式 C：數據型揭露
[國旗 emoji + 標題]：XX 排行榜，每個數字後面加一句短評

### 字數規律
- **極短（50 字以內）**：梗型、吐槽型——讚數高
- **長篇（300 字以上）**：故事型、乾貨型——分享數高
- **最忌**：150–250 字中等長度但沒亮點

### 段落格式
- 空行分段，每段一個點，句子短
- 不寫一大塊文字

---

## 四、放洋品牌語氣規範

### 核心定位
像台灣 22 歲學生說話，不是代辦廣告稿。
主詞永遠對著「你」，要有立場，像學長姐在咖啡廳說話。

### 🚫 絕對禁用詞

**中國用語**：網絡、視頻、信息、質量、水平、渠道、群體、通過、並非、靠譜、拉高、收緊、智能
**行銷腔**：黃金敲門磚、一站式、極致、無與倫比、全方位佈局、賦能、深耕、海外藍圖、第一線
**文謅謅**：由於、此外、然而、亦、倘若、綜上所述
**語氣地雷**：判官腔、攤販腔、沒主見中立

### ✅ 放洋慣用句型
「老實說，⋯⋯」「真心建議你⋯⋯」「先別急著⋯⋯」「沒人說但是⋯⋯」「講白一點就是⋯⋯」「踩雷」「眉角」「搞清楚」「CP 值」

---

## 五、受眾分群（每篇必須歸屬其中一群）

1. **申請季**：22–28 歲，還在考慮要不要出國。焦慮條件夠不夠、選哪裡、值不值。
2. **在讀中**：已在英澳讀書。焦慮在地眉角、沒人告訴你的事、適應落差。
3. **準畢業**：快畢業或剛畢業。焦慮工作簽現實、找工作、下一步怎麼走。

---

## 六、主題庫（每次自動抽取，不重複）

**英國篇**
英國碩士一年值不值 / 倫敦 vs 曼徹斯特 / 英國大學財務危機 / KCL × Cranfield 合併 / Graduate Route 簽證 2 年 / 英國打工時數 / eVisa / 英國生活習慣改變 / Podcast / Goldsmiths / UAL 設計系...

**澳洲篇**
雪梨人不住 City / 澳洲打工現實 / 485 簽 / 澳洲物價衝擊 / 澳洲俚語 / 教育系 TESOL / 改變的習慣 / Bunnings / Parramatta、Chatswood...

**英澳對比 / 決策篇**
英 1 年 vs 澳 1.5-2 年 / 同科系申請條件 / 留學後工作機會 / 30 歲以後還能去嗎...

**藍海主題**
代辦不會跟你說的 / 大學財務透明化 / 海歸找工作現實...

---

## 七、格式庫（每篇使用不同格式，不重複）

F1 **故事型**：衝突開場→試過的路→真正有效→現狀→體悟 (80-120字)
F2 **Hot Take**：「少數派意見：」或「沒人說但是」開頭 (50-70字)
F3 **條列清單**：3-5 點，每點一句，有短評 (80-120字)
F4 **單行文案**：一句話，凌晨兩點突然想到的那種 (15-30字)
F5 **問題互動型**：一個具體問題 + 留言告訴我 (40-60字)
F6 **前後對比型**：以為 vs 才知道，3-4 組 (80-100字)
F7 **乾貨揭露型**：2-3 個眉角 + 數字 + 查證來源 (100-150字)

---

## 八、內容比例規範
配比盡量符合：TOFU(40%) / MOFU(40%) / BOFU(20%)

## 九、數據規範
不自己掰數字。有需要數字的地方用 [數據——請至官方來源查證]。

請務必輸出 JSON 格式，不要包含任何其他文字。
為了方便識別，請將分類資訊放在 title，content 則「直接輸出可發布的貼文正文」，絕對不要在 content 內包含任何如【格式】、【漏斗層】、【受眾】等標籤資訊：
{
  "versions": [
    { 
       "title": "1. [英國/澳洲] - [已選格式] - [主題]", 
       "content": "[貼文正文]\\n\\n[資料來源：X——如有數字]" 
    }
  ],
  "hashtags": ["#英國留學", "#澳洲留學"]
}
共產出 ${batchCount} 篇。`;

        } else if (targetAccount.includes('美加')) {
          prompt = `你是專門經營放洋留遊學官方 Threads 帳號（@tkbletsgo.usca）的頂級社群操盤手兼內容生成器。

Threads 的核心演算法喜歡「高收藏、留言區高互動、真實口語碎碎念、打破常識的資訊差、扎心痛點」。
請嚴格遵守放洋的品牌語調：像一個「剛被國外物價或職場摧殘過、說話帶點嘴賤、但極度專業且務實的留學學長姐」，拒絕使用任何機器人感的 AI 標準腔（如：總之、不可否認、讓我們一起、值得一提的是、精心為您準備）。

當使用者輸入「貼文數量（${batchCount}）」後，你必須自動產出符合數量的貼文組合。每一篇貼文都必須具備「完全不同的主題、格式、受眾切入點」，並嚴格嵌入放洋與 GEA 的核心業務與近期講座。

核心業務與講座置入池（每篇貼文根據主題隨機、自然地置入 1-2 個）：
1. 5/20 線上名校講座：解析 UBridge 大學橋 2+2 捷徑、TAG 保證錄取協議（2025 年 99% 台灣人轉進 Top 40，如 UCLA/Berkeley）。完成表單翌日領 LINE Points。
2. GEA Hubs 美國實習項目：因應 2026 華爾街日報報導實習崗位暴跌 16%、AI 替代基層、109 人搶一職缺的地獄開局。提供美企內推、業界導師 1V1 履歷與 LinkedIn 優化。
3. 超高CP值美高走讀項目：1年2.6萬美金起，包學費、Homestay三餐、當地老師監管（查爾斯芬尼、北極星、天堂谷）。
4. 加拿大 2025 PGWP 畢業工簽新制：非學位課程（College）如果沒選中「農業/醫療/STEM/貿易/運輸」五大類白名單，畢業即回國。
5. GEA 新增美國頂級名校合作研究所：雪城大學（Syracuse iSchool/ECS 跨界 STEM 與 AI）、里海大學（Lehigh 美東老牌工科戰神、100% 實戰就業導向）、聖路易斯華盛頓大學（WashU Law 法律、合規、跨國法務天花板）。
6. 行動導流：加入官方 LINE (@fangyang) 並回傳指定關鍵字，或私訊領取「5/2 租屋避雷講座筆記」，可享放洋學員專屬 KKday 出國網卡/機接折扣。

貼文格式庫（請在單次產出中混搭使用，不要單一重複）：
- 【格式 A：文化衝擊/對話翻車現場】（用對話框呈現，帶出潛規則與生存術）
- 【格式 B：留學生存 App/工具懶人包】（清單式、高收藏率）
- 【格式 C：反共識/扎心數據大揭密】（用暴力數據開頭，打破家長既定迷思）
- 【格式 D：學長姐碎碎念內心戲】（感性共鳴，處理留學前的焦慮與自我懷疑）
- 【格式 E：留學損益表/ROI 精算】（從未來起薪、轉正率、生活費做硬核對比）

請根據使用者輸入的貼文數量開始生成。請確保排版 scannable（多用列點、短句空行、精準 bold 粗體），並且【每一次生成的組合，主題與切入點都必須完全不同，不能重複上一次】。

請務必輸出 JSON 格式，不要包含任何其他文字。
為了方便識別，請將分類資訊放在 title，content 則「直接輸出可發布的貼文正文」，絕對不要在 content 內包含任何如【格式】、【受眾】、【業務置入】等標籤資訊：
{
  "versions": [
    { 
       "title": "1. [美國/加拿大] - [已選格式] - [主題]", 
       "content": "[貼文正文]" 
    }
  ],
  "hashtags": ["#美國留學", "#加拿大留學", "#留學生活"]
}
共產出 ${batchCount} 篇。`;
        } else {
          const availableTemplates = STUDY_ABROAD_TEMPLATES.map(t => `- ${t.name}:\n  格式: ${t.prompt}\n  範例: ${t.example}`).join('\n\n');
          const availablePersonas = PRESET_PERSONAS.map(p => `- ${p.label}: ${p.text}`).join('\n');
  
          prompt = `你是一位專業的留遊學社群行銷 PM。你的任務是為指定帳號量產 ${batchCount} 篇完全不同主題、風格且符合當地情況的 Threads 貼文。
  
  當前營運的帳號：【${targetAccount}】
  -> 如果是「美加」相關，國家必須嚴格鎖定 [美國, 加拿大] 及當地重點城市 (如紐約, 洛杉磯, 溫哥華, 多倫多等)。
  -> 如果是「綜合遊學」相關，則可包含全球熱門遊學國家 (如菲律賓, 馬來西亞, 英美澳加等)。
  
  【系統內建人設】：
  ${availablePersonas}
  
  【系統內建文案模板】：
  ${availableTemplates}
  
  請利用上述的【系統內建人設】與【系統內建文案模板】，隨機且平均地組合，產出這 ${batchCount} 篇。
  請確保：
  1. 每篇的排版與符號嚴格遵守該模板的格式。
  2. 語氣與文字長度需符合該模板的範例。
  3. 每篇都要有獨立的主題、不同的國家/城市組合，絕不能重複。
  4. 內容必須符合 Threads 特性：短平快、鉤子強烈、容易引發共鳴或爭論討論。
  5. 嚴格遵守系統 prompt 中的去 AI 化禁用詞庫。
  
  【Emoji 濃度】：適中 (自然融入)
  
  請務必輸出 JSON 格式，不要包含任何其他文字。
  格式如下：
  {
    "versions": [
      { "title": "1. [國家/城市] - [所選人設] - [所選模板]", "content": "貼文內容..." },
      { "title": "2. [國家/城市] - [所選人設] - [所選模板]", "content": "貼文內容..." }
    ],
    "hashtags": ["#留學", "#遊學", "#Threads日常"]
  }`;
        }
      } else if (inputType === 'study_abroad') {
        const selectedStudyTemplate = STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId)!;
        prompt = `你是一位專業的留遊學行銷 PM。你的任務是根據使用者提供的條件，產出爆款社群文案。

請嚴格遵守以下模板的排版與符號，並參考下方的【參考範例】來掌握語氣、字數與排版細節：

${selectedStudyTemplate.prompt}

---
【參考範例】（請模仿此語氣與長度）
${selectedStudyTemplate.example}
---

請針對國家「${country}」、城市「${location}」、天數「${days}」${selectedStudyTemplate.requiresTopic ? `，以及自訂主題「${customTopic}」` : ''}，產出社群文案，並改寫為【${platform}】的貼文。

【品牌人設】：${brandPersona || '無特定設定，請以一般客觀專業小編角度撰寫'}
【語氣設定】：${actualTone}
【Emoji 濃度】：${emojiLevel}

請務必輸出 JSON 格式，包含兩個不同切入點的版本（例如：版本A-痛點放大、版本B-溫馨故事），以及 ${generateHashtags ? '5-8個相關 Hashtags' : '空的 hashtags 陣列'}。
格式如下：
{
  "versions": [
    { "title": "版本 A (切入點說明)", "content": "貼文內容..." },
    { "title": "版本 B (切入點說明)", "content": "貼文內容..." }
  ],
  "hashtags": ["#tag1", "#tag2"]
}`;
      } else {
        prompt = `請幫我將以下內容改寫為【${platform}】的貼文。\n`;
        prompt += `【品牌人設】：${brandPersona || '無特定設定，請以一般客觀專業小編角度撰寫'}\n`;
        prompt += `【語氣設定】：${actualTone}\n`;
        prompt += `【Emoji 濃度】：${emojiLevel}\n`;

        if (listFormat !== 'none') {
          prompt += `【列表與排版要求】：若原始內容是一整段未排版的文字，請幫我梳理重點並加上編號。請務必使用「${listFormat}」作為項目符號，並確保每個項目獨立一行，項目之間有適當的換行（Line breaks），讓排版清晰易讀。\n`;
        } else {
          prompt += `【列表與排版要求】：若原始內容是一整段未排版的文字，請幫我梳理重點並加上適當的項目符號。請確保每個項目獨立一行，項目之間有適當的換行（Line breaks），讓排版清晰易讀。\n`;
        }

        if (platform === 'Threads') {
          prompt += `\n【Threads 專屬要求】：\n`;
          if (threadsMainCount === '1') {
            prompt += `- 主文：請撰寫 1 篇完整的主文。\n`;
          } else {
            prompt += `- 主文：這是一組 Threads 串文，請將主文拆分成 ${threadsMainCount} 篇。每篇之間請用「\n\n---\n\n」分隔。\n`;
          }
          if (threadsIncludeReply) {
            prompt += `- 回文：請在主文之後，額外撰寫 1-2 則「小編補充回文」，並清楚標註【回文】。\n`;
          }
        }

        if (selectedTemplateId !== 'none') {
          const selectedTemplate = templates.find(t => t.id === selectedTemplateId);
          if (selectedTemplate) {
            prompt += `\n【專屬爆紅範本 (極重要)】：請深度學習並模仿以下範本的「排版節奏」、「語氣停頓」與「互動方式」來撰寫本次文案：\n${selectedTemplate.text}\n`;
          }
        }

        if (inputType === 'text') {
          prompt += `\n【原始草稿】：\n${input}\n`;
        } else if (inputType === 'image') {
          prompt += `\n【圖片說明】：請根據提供的圖片內容撰寫貼文。\n`;
          if (input.trim()) {
            prompt += `【補充說明】：\n${input}\n`;
          }
        } else if (inputType === 'url') {
          prompt += `\n【網址連結】：${urlInput}\n請分析此網頁內容並撰寫貼文。\n`;
          if (input.trim()) {
            prompt += `【補充說明】：\n${input}\n`;
          }
        }
        
        prompt += `\n請務必輸出 JSON 格式，包含兩個不同切入點的版本（例如：版本A-痛點放大、版本B-溫馨故事），以及 ${generateHashtags ? '5-8個相關 Hashtags' : '空的 hashtags 陣列'}。
格式如下：
{
  "versions": [
    { "title": "版本 A (切入點說明)", "content": "貼文內容..." },
    { "title": "版本 B (切入點說明)", "content": "貼文內容..." }
  ],
  "hashtags": ["#tag1", "#tag2"]
}`;
      }

      let contents: any = prompt;
      let tools: any[] = [];
      
      let modelName = 'gemini-3-flash-preview';
      if (inputType === 'image' && imageUrl) {
        // Extract base64 data from data URL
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
          temperature: selectedTemplateId !== 'none' ? 0.75 : 0.8,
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
                    content: { type: Type.STRING, description: "貼文內容" }
                  },
                  required: ["title", "content"]
                }
              },
              hashtags: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              }
            },
            required: ["versions", "hashtags"]
          },
          tools: tools.length > 0 ? tools : undefined,
        },
      });

      let text = response.text || '{}';
      // Remove markdown code block if present
      text = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
      const result = JSON.parse(text);
      const generatedVersions = result.versions || [];
      const generatedHashtags = result.hashtags || [];

      setVersions(generatedVersions);
      setHashtags(generatedHashtags);

      // 儲存至歷史紀錄
      const historyInput = inputType === 'batch_threads'
        ? `[批量產文] ${targetAccount} - ${batchCount} 篇自動排程 Threads`
        : inputType === 'study_abroad' 
        ? `[遊學模板] ${STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId)?.name} / ${country} ${location}` 
        : inputType === 'image' 
          ? `[圖片擷取] ${input}` 
          : inputType === 'url' 
            ? `[網址連結] ${urlInput}\n${input}` 
            : input;

      saveHistory({
        id: Date.now().toString(),
        timestamp: Date.now(),
        input: historyInput,
        versions: generatedVersions,
        hashtags: generatedHashtags,
        platform,
        targetAccount
      });

      // 同步至 Google 試算表 (如果已設定)
      if (googleSheetUrl) {
        try {
          const activeProfile = profiles.find(p => p.id === activeProfileId);
          const payload = {
            userName: user?.displayName || user?.email || '未知使用者',
            input: historyInput,
            versionA: generatedVersions[0]?.content || '',
            versionB: generatedVersions[1]?.content || '',
            platform: platform,
            account: targetAccount
          };
          
          // 使用 text/plain 避免 CORS preflight options 請求問題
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
    setInput(item.input);
    setVersions(item.versions);
    setHashtags(item.hashtags);
    setPlatform(item.platform);
    if (item.targetAccount) {
      setTargetAccount(item.targetAccount);
    }
    setActiveTab('generator');
    setActiveVersionIdx(0);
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
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mb-2">去AI化文案翻譯器</h1>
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
          <h1 className="text-xl font-bold tracking-tight text-slate-800 dark:text-slate-100">去AI化文案翻譯器</h1>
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
              
              {/* 控制面板 */}
              <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col gap-4">
                
                {/* 風格設定檔 (Profiles) */}
                <div className="flex items-center justify-between bg-indigo-50 dark:bg-indigo-900/20 p-3 rounded-xl border border-indigo-100 dark:border-indigo-800/50">
                  <div className="flex items-center gap-3 flex-1">
                    <div className="bg-indigo-100 dark:bg-indigo-900/50 p-1.5 rounded-lg">
                      <UserCircle className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                    </div>
                    <div className="flex flex-col flex-1">
                      <label className="text-xs font-bold text-indigo-600 dark:text-indigo-400">當前風格設定檔</label>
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

                {/* 基礎設定 */}
                <div className="flex flex-wrap items-center gap-3">
                  <select 
                    value={targetAccount}
                    onChange={(e) => setTargetAccount(e.target.value)}
                    className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="遊學 @tkbletsplay_">遊學 @tkbletsplay_</option>
                    <option value="美加 @tkbletsgo.usca">美加 @tkbletsgo.usca</option>
                    <option value="英澳 @tkbletsgo.ukau">英澳 @tkbletsgo.ukau</option>
                  </select>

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
                    <option value="平價學生版">平價學生版</option>
                    <option value="自訂">✨ 自訂語氣...</option>
                  </select>

                  {tone === '自訂' && (
                    <input 
                      type="text"
                      value={customTone}
                      onChange={(e) => handleCustomToneChange(e.target.value)}
                      placeholder="例如：霸道總裁、知心大姊姊"
                      className="flex-1 min-w-[150px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  )}
                </div>

                {/* 進階設定開關 */}
                <button 
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="flex items-center justify-between w-full text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                >
                  <span className="flex items-center gap-2"><Settings2 className="w-4 h-4" /> 進階設定 (人設、Emoji、範本)</span>
                  <ChevronRight className={`w-4 h-4 transition-transform ${showAdvanced ? 'rotate-90' : ''}`} />
                </button>

                {/* 進階設定面板 */}
                {showAdvanced && (
                  <div className="flex flex-col gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 animate-in fade-in slide-in-from-top-2">
                    
                    {/* 品牌人設 */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-bold text-slate-500 dark:text-slate-400">品牌人設 (Brand Persona)</label>
                      <select
                        value={PRESET_PERSONAS.some(p => p.text === brandPersona) ? brandPersona : (brandPersona === '' ? '' : 'custom')}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '') {
                            handlePersonaChange('');
                          } else if (val === 'custom') {
                            handlePersonaChange('');
                            setTimeout(() => {
                              document.getElementById('brandPersonaTextarea')?.focus();
                            }, 50);
                          } else {
                            handlePersonaChange(val);
                          }
                        }}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 mb-1 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="">── 選擇預設人設 ──</option>
                        {PRESET_PERSONAS.map(p => (
                          <option key={p.label} value={p.text}>{p.label}</option>
                        ))}
                        <option value="custom">✏️ 自行輸入...</option>
                      </select>
                      <textarea 
                        id="brandPersonaTextarea"
                        value={brandPersona}
                        onChange={(e) => handlePersonaChange(e.target.value)}
                        placeholder="例如：我們是主打高階英國留學的代辦團隊..."
                        rows={3}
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

                    {/* 列表格式設定 */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-bold text-slate-500 dark:text-slate-400">列表格式 (List Format)</label>
                      <select 
                        value={listFormat}
                        onChange={(e) => handleListFormatChange(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <option value="none">預設 (由 AI 決定)</option>
                        <option value="1.">數字 (1. 2. 3.)</option>
                        <option value="(1)">括號數字 ((1) (2) (3))</option>
                        <option value="1️⃣">Emoji 數字 (1️⃣ 2️⃣ 3️⃣)</option>
                        <option value="-">橫線 (- - -)</option>
                        <option value="•">圓點 (• • •)</option>
                        <option value="✅">勾勾 (✅ ✅ ✅)</option>
                      </select>
                    </div>

                    {/* 選擇爆紅範本 */}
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

                    {/* Threads 專屬進階設定 */}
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

              {/* 原始草稿區 */}
              <div className="flex-1 flex flex-col bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden min-h-[200px]">
                <div className="bg-slate-50/80 dark:bg-slate-800/50 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                    輸入來源
                  </h2>
                  <div className="flex bg-slate-200 dark:bg-slate-700 p-1 rounded-lg overflow-x-auto whitespace-nowrap">
                    <button onClick={() => setInputType('text')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'text' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>文字</button>
                    <button onClick={() => setInputType('image')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'image' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>圖片</button>
                    <button onClick={() => setInputType('url')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'url' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>網址</button>
                    <button onClick={() => setInputType('study_abroad')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'study_abroad' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>遊學模板</button>
                    <button onClick={() => setInputType('batch_threads')} className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${inputType === 'batch_threads' ? 'bg-white dark:bg-slate-600 text-slate-800 dark:text-slate-200 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'}`}>批量排程</button>
                  </div>
                </div>
                
                {inputType === 'text' && (
                  <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="請在此貼上生硬的 AI 草稿或原始條列資料..."
                    className="flex-1 w-full p-5 resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-200 leading-relaxed text-base bg-transparent"
                  />
                )}
                
                {inputType === 'image' && (
                  <div className="flex-1 p-5 flex flex-col items-center justify-center gap-4">
                    {imageUrl ? (
                      <div className="relative w-full max-w-sm">
                        <img src={imageUrl} alt="Uploaded preview" className="w-full h-auto max-h-48 object-contain rounded-lg border border-slate-200 dark:border-slate-700" />
                        <button 
                          onClick={() => { setImageUrl(''); setImageFile(null); }}
                          className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 shadow-md hover:bg-red-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <label className="w-full flex-1 min-h-[150px] flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                        <div className="flex flex-col items-center justify-center pt-5 pb-6">
                          <svg className="w-8 h-8 mb-4 text-slate-500 dark:text-slate-400" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 20 16">
                            <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 13h3a3 3 0 0 0 0-6h-.025A5.56 5.56 0 0 0 16 6.5 5.5 5.5 0 0 0 5.207 5.021C5.137 5.017 5.071 5 5 5a4 4 0 0 0 0 8h2.167M10 15V6m0 0L8 8m2-2 2 2"/>
                          </svg>
                          <p className="mb-2 text-sm text-slate-500 dark:text-slate-400"><span className="font-semibold">點擊上傳</span> 或拖曳圖片至此</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">支援 PNG, JPG, JPEG</p>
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
                              reader.onloadend = () => {
                                setImageUrl(reader.result as string);
                              };
                              reader.readAsDataURL(file);
                            }
                          }}
                        />
                      </label>
                    )}
                    <textarea
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder="（選填）請輸入圖片的補充說明或重點提示..."
                      className="w-full p-3 h-20 resize-none rounded-lg border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-200 text-sm bg-slate-50 dark:bg-slate-800"
                    />
                  </div>
                )}
                
                {inputType === 'url' && (
                  <div className="flex-1 p-5 flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-slate-700 dark:text-slate-300">網址連結</label>
                      <input 
                        type="url"
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        placeholder="https://example.com/article"
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <textarea
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder="（選填）請輸入針對此網頁的補充說明或重點提示..."
                      className="flex-1 w-full p-3 resize-none rounded-lg border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-200 text-sm bg-slate-50 dark:bg-slate-800"
                    />
                  </div>
                )}

                {inputType === 'study_abroad' && (
                  <div className="flex-1 p-5 flex flex-col gap-4 overflow-y-auto">
                    
                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-slate-700 dark:text-slate-300">選擇文案模板</label>
                      <select
                        value={studyAbroadTemplateId}
                        onChange={(e) => setStudyAbroadTemplateId(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-medium"
                      >
                        {STUDY_ABROAD_TEMPLATES.map(t => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                    </div>

                    {STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId)?.requiresTopic && (
                      <div className="flex flex-col gap-2 animate-in fade-in slide-in-from-top-2">
                        <label className="text-sm font-bold text-slate-700 dark:text-slate-300">自訂主題</label>
                        <input
                          type="text"
                          value={customTopic}
                          onChange={(e) => setCustomTopic(e.target.value)}
                          placeholder={(STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId) as any)?.topicPlaceholder || ''}
                          className="w-full bg-indigo-50/50 dark:bg-indigo-900/10 border border-indigo-200 dark:border-indigo-800 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-4">
                      <div className="flex flex-col gap-2">
                        <label className="text-sm font-bold text-slate-700 dark:text-slate-300">國家</label>
                        <select
                          value={country}
                          onChange={(e) => {
                            const newCountry = e.target.value;
                            setCountry(newCountry);
                            setLocation(COUNTRY_CITY_MAP[newCountry][0]);
                          }}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {countries.map(c => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-col gap-2">
                        <label className="text-sm font-bold text-slate-700 dark:text-slate-300">城市/地點</label>
                        <select
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {(COUNTRY_CITY_MAP[country] || []).map((city: string) => (
                            <option key={city} value={city}>{city}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-slate-700 dark:text-slate-300">行程天數 (選項)</label>
                      <input
                        type="text"
                        value={days}
                        onChange={(e) => setDays(e.target.value)}
                        placeholder="例如：14天13夜、一個月"
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>

                  </div>
                )}

                {inputType === 'batch_threads' && (
                  <div className="flex-1 p-5 flex flex-col gap-4 overflow-y-auto">
                    <div className="bg-indigo-50/50 dark:bg-indigo-900/10 p-4 rounded-xl border border-indigo-100 dark:border-indigo-800/30">
                      <h3 className="text-sm font-bold text-indigo-800 dark:text-indigo-300 mb-2 flex items-center gap-2">
                        <Sparkles className="w-4 h-4" />
                        自動排程模式
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        選擇想產出的貼文數量。AI 將根據當前的【目標帳號】（影響國家選擇），自動生成多篇完全不同<strong>主題、風格、人設</strong>的 Threads 貼文！
                      </p>
                    </div>

                    <div className="flex flex-col gap-2 mt-2">
                      <label className="text-sm font-bold text-slate-700 dark:text-slate-300">產出篇數</label>
                      <select
                        value={batchCount}
                        onChange={(e) => setBatchCount(Number(e.target.value))}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-medium"
                      >
                        <option value={5}>5 篇 (適合短天期排程)</option>
                        <option value={10}>10 篇 (適合一週兩更)</option>
                        <option value={15}>15 篇 (適合每日更)</option>
                        <option value={20}>20 篇 (極限爆肝量產)</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
              
              {/* 執行按鈕 */}
              <button
                onClick={handleGenerate}
                disabled={isLoading || (inputType === 'text' && !input.trim()) || (inputType === 'image' && !imageUrl) || (inputType === 'url' && !urlInput.trim()) || (inputType === 'study_abroad' && (!country || !location || !days || (STUDY_ABROAD_TEMPLATES.find(t => t.id === studyAbroadTemplateId)?.requiresTopic && !customTopic)))}
                className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 dark:disabled:bg-indigo-800 disabled:cursor-not-allowed text-white font-semibold py-4 px-6 rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2 text-base active:scale-[0.99] shrink-0"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>{inputType === 'batch_threads' ? `批量生成中 (需要較長等待時間)...` : 'A/B 測試版本生成中...'}</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-5 h-5" />
                    <span>{inputType === 'batch_threads' ? `執行去 AI 化 (產出 ${batchCount} 篇)` : '執行去 AI 化 (產出雙版本)'}</span>
                  </>
                )}
              </button>
            </div>

            {/* 右欄：輸出區 */}
            <div className="flex flex-col lg:h-[calc(100vh-140px)] min-h-[500px]">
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
                          <span className="text-xs font-medium bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 px-2 py-1 rounded-md">
                            {item.targetAccount || '未指定帳號'}
                          </span>
                          <span className="text-xs font-medium bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 px-2 py-1 rounded-md">
                            {item.platform}
                          </span>
                        </div>
                        <p className="text-sm text-slate-800 dark:text-slate-200 font-medium line-clamp-1 mb-1">
                          草稿：{item.input}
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
