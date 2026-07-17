# 去 AI 化圖書行銷文案產生器 (Book Marketing Copywriter)

這是一個專為出版社、書店與圖書社群小編打造的 AI 行銷文案生成系統。以「書籍素材」為唯一事實來源，結合行銷漏斗、三大人設引擎與去 AI 化過濾機制，快速把書中的金句、章節與重點，轉譯成有真人溫度、能在社群引發共鳴的短貼文（IG / Threads / Facebook）。

## ✨ 核心功能

*   **共用書庫與忠實生成（2026-07 MVP）**：
    *   **一次建檔、重複使用**：一本書＝一筆書庫資料（基本資料＋素材顆粒），全團隊共用（登入即可讀寫，單一權限），生成時「選書」自動帶入素材，不必每次重貼。
    *   **素材顆粒化**：金句／章節摘要／書摘段落／核心重點／書訊文案／事實數據六種類型，每顆必帶出處（第幾章／頁碼），並有「已驗證」標記。
    *   **忠實生成鐵則**：AI 只能使用勾選的素材（編號 M1…Mn 餵入），素材沒有的事實一律不得杜撰；表達自由、事實忠實。
    *   **引用回指可查證**：每版文案回傳 citations（用了哪幾顆素材），介面可點開核對原文與出處。
    *   **素材不足退場**：生成前檢查勾選素材數；生成後模型可回報 needsMoreMaterial＋缺什麼，系統顯示「去書庫補素材」而不是硬掰。
    *   **全文冷凍封存**：受版權全文只做備份（切塊存 Firestore fulltext 子集合、入庫需勾授權確認），**AI 生成永遠不讀全文**，只讀策展素材。
*   **書籍素材驅動**：輸入書名、作者、核心客群／痛點標籤，並貼上章節原文、精華金句或重點摘要（支援 1000 字以上）。AI 只依據你提供的素材發揮，杜絕憑空捏造的罐頭話。
*   **行銷漏斗與智慧派工**：
    *   受眾生命週期階段：**TOFU 陌生引流 / MOFU 信任建立 / BOFU 行動轉換**。
    *   選定漏斗階段後，系統自動高亮推薦適合的內容分類，並套用預設人設。
*   **三大人設引擎（A / B / C）**：每個人設內建四層生成參數（開頭公式、段落節奏、符號規則、禁止句型）——
    *   **A．知識精煉師**：短句、乾淨俐落（MOFU→BOFU）。
    *   **B．職場陪跑人**：場景敘事、第二人稱、有溫度（TOFU→MOFU）。
    *   **C．觀點狙擊手**：極短句、製造斷層、觀點犀利（TOFU）。
*   **七大內容分類範本**：金句重擊卡、打破迷思卡、乾貨拆解步驟、真實情境說書、痛點自檢／實測、跨書對決、限時購書決策卡。
*   **強化版去 AI 化**：
    *   系統提示詞內建禁用詞庫（公關腔、教科書大道理、生硬轉折詞）與「真人感轉換公式」（把抽象理論改寫成具體動作＋場景）。
    *   生成後即時掃描並標記殘留的機器人味／公關腔詞彙，提示手動改寫。
*   **輔助素材來源**：除了文字素材，亦可上傳書封／書訊圖片，或貼上書訊／導讀網址讓 AI 解析。
*   **A/B 雙版本、局部改寫、語氣檢測**：一次產出兩個切入點；可框選文字做 AI 局部改寫；並以「人味指數」檢測文案。
*   **風格微調（選填）**：保留「讓 AI 學習我的風格」與品牌風格補充，可疊加在人設之上。
*   **歷史紀錄與備份**：整合 Firebase Auth 與 Firestore，依帳號安全儲存歷史；可匯出／匯入 JSON，並選擇同步至 Google 試算表。

## 🛠️ 技術棧 (Tech Stack)

*   **前端框架**: React 19, Vite, TypeScript
*   **樣式與 UI**: Tailwind CSS v4（深紫靛書店沙龍色調）, Space Grotesk / Inter / JetBrains Mono, Lucide React
*   **後端/伺服器**: Express (Node.js) + Vite Middleware
*   **資料與身份驗證**: Firebase (Firestore, Authentication)
*   **AI 引擎**: Google Gemini API (`@google/genai` SDK)

## 🚀 本地開發指南

### 1. 安裝依賴套件

```bash
npm install
```

### 2. 環境變數設定

於專案根目錄建立 `.env`（可參考 `.env.example`）：

```env
# Gemini API 設定 (後端使用)
GEMINI_API_KEY=your_gemini_api_key_here

# Firebase 相關設定 (前端使用)
VITE_FIREBASE_API_KEY=your_firebase_api_key
VITE_FIREBASE_AUTH_DOMAIN=your_project_id.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your_project_id
VITE_FIREBASE_STORAGE_BUCKET=your_project_id.appspot.com
VITE_FIREBASE_MESSAGING_SENDER_ID=your_sender_id
VITE_FIREBASE_APP_ID=your_app_id
```

也可以在應用程式內的「API Key」設定面板直接輸入 Gemini 金鑰（僅儲存在瀏覽器）。

### 3. 啟動開發伺服器

```bash
npm run dev
```

開發伺服器預設運行於 `http://localhost:3000`。

### 4. 編譯與生產環境執行

```bash
npm run build
npm run start
```

## 🗂️ 資料結構 (Firestore)

沿用既有的 `history` / `templates` / `profiles` collection。圖書行銷相關欄位以附加欄位形式寫入 `history` 文件：

```jsonc
{
  "bookTitle": "原子習慣",
  "author": "詹姆斯·克利爾",
  "painTags": ["#習慣養成", "#自我成長"],
  "audienceStage": "TOFU",
  "category": "分類 2：打破迷思卡",
  "persona": "C．觀點狙擊手",
  "input": "《原子習慣》｜分類 2 打破迷思卡｜人設 C 觀點狙擊手",
  "versions": [{ "title": "版本 A (痛點放大)", "content": "..." }],
  "hashtags": ["#原子習慣"],
  "platform": "IG 貼文",
  "timestamp": 0,
  "createdBy": "firebase_auth_uid"
}
```
