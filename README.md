# AI 文案生成器 (AI Copywriting Assistant)

這是一個專為留學/遊學代辦與社群小編打造的 AI 社群文案生成系統。利用 Gemini AI 強大的生成與分析能力，協助快速將草稿、圖片或網頁連結轉化為高品質的社群貼文（如 IG 貼文、Threads）。

## ✨ 核心功能

*   **多模式輸入**：支援純文字草稿、上傳圖片（識別圖片內容生成文案）、以及網址解析。
*   **多平台適配**：可一鍵切換產出適合 **IG 貼文** 或 **Threads**（支援串文拆分）的內容格式。
*   **自訂與預設品牌人設**：內建超過 10 種針對留學產業的情境人設（如：留學過來人、美加職涯顧問、爸媽翻譯官等），並且支援自行微調，讓每次產出的文案更加貼近品牌語氣。
*   **風格除錯與分析**：可貼上過去的社群貼文，讓 AI 自動學習並分析你的品牌人設與寫作風格。
*   **文案細節微調**：彈性調整語氣（專業、幽默、情緒化等）、Emoji 濃度（低、中、高）與是否自動產生 Hashtag。
*   **歷史紀錄追蹤與備份**：
    *   整合 Firebase Auth 及 Firestore，將歷史生成結果依照使用者帳號安全儲存。
    *   支援將文案歷史自動同步至 Google 試算表 (Google Sheets APP Script)，方便團隊共編與留存，並帶有切換「目標帳號」功能（如：遊學、美加、英澳）。

## 🛠️ 技術棧 (Tech Stack)

*   **前端框架**: React 18, Vite, TypeScript
*   **樣式與 UI**: Tailwind CSS, Lucide React (Icons)
*   **後端/伺服器**: Express (Node.js), Vite Middleware (支援全端架構)
*   **資料與身份驗證**: Firebase (Firestore, Authentication)
*   **AI 引擎**: Google Gemini API (`@google/genai` SDK)
    *   *Gemini 3 Flash* (文字處理、風格學習)
    *   *Gemini 1.5 Flash* (圖片辨識)

## 🚀 本地開發指南

### 1. 安裝依賴套件

請確認您的環境已安裝 Node.js，然後執行：

```bash
npm install
```

### 2. 環境變數設定

在專案根目錄建立一組 `.env` 檔案（可參考 `.env.example`）：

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

### 3. 啟動開發伺服器

執行以下指令啟動包含前端 Vite 與後端 Express 的開發環境：

```bash
npm run dev
```

開發伺服器預設運行於 `http://localhost:3000`。

### 4. 編譯與生產環境執行

若要編寫為生產環境版本並啟動：

```bash
npm run build
npm run start
```
