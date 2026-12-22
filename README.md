# metéōron

用中央氣象署開放資料做的天氣頁面，和 Claude 的「CWA-MCP」連接器放在同一個 Cloudflare Worker 裡。

- 打開頁面會詢問你的位置，挑最近的縣市和鄉鎮；不允許定位時可以用選單選。
- 每次打開都向氣象署抓最新資料：縣市一週與今明 36 小時預報、鄉鎮逐三小時預報、最近測站的觀測、天氣警特報、日出日沒。
- 氣象署授權碼只存在 Cloudflare 的 Secret 裡，不在這個 repo、不在頁面、也不會出現在任何回應裡。

## 網址

| 網址 | 內容 |
|---|---|
| `https://mjay-atm.github.io/meteoron/` | 天氣頁面（GitHub Pages） |
| `https://cwa-mcp.<你的名稱>.workers.dev/` | 同一個天氣頁面（Worker 直接提供） |
| `/api/overview` | 全台各縣市預報、觀測、警特報（頁面用） |
| `/api/town?county=桃園市&town=桃園區` | 鄉鎮逐三小時預報、附近測站、日出日沒（頁面用） |
| `/api/towns?county=桃園市` | 縣市內各鄉鎮的一週逐 12 小時預報（各行政區地圖用） |
| `/mcp/<MCP_SECRET>` | Claude 連接器，網址和以前一樣 |

## 檔案

```
public/index.html   天氣頁面（HTML、CSS、JavaScript 都在這一個檔案）
public/_headers     頁面的安全標頭
public/geo/         各縣市鄉鎮界線（地圖用，每個縣市一個小檔）
src/index.js        Worker 進入點：分流到頁面、資料 API、連接器
src/api.js          頁面用的資料 API（來源檢查、次數限制、快取）
src/mcp.js          Claude 連接器（MCP）
src/cwa.js          氣象署 API 用戶端與資料整理（兩邊共用）
test/               用模擬資料的測試（npm test）
scripts/build-pages.mjs        產生 GitHub Pages 版頁面（加上 Worker 網址）
scripts/build-geo.mjs          產生 public/geo/ 的界線檔（界線資料更新時才需要重跑）
.github/workflows/pages.yml    GitHub Pages 自動發佈
wrangler.toml       Cloudflare 部署設定
```

## 第一次設定：讓 Cloudflare 從 GitHub 自動部署（用 iPhone 就可以）

Cloudflare 的畫面偶爾改版，按鈕名稱可能略有不同。用 Safari 開，畫面太擠可以橫向。

1. 登入 https://dash.cloudflare.com ，打開「Workers & Pages」（可能在「Compute」底下），點你現有的 Worker **cwa-mcp**。
2. 進「Settings」，找到「Build」區塊，按「Git repository」旁邊的「Connect」。
3. 選「GitHub」。第一次會跳到 GitHub 要你安裝 Cloudflare 的 GitHub App：
   - 帳號選你自己的。
   - 「Repository access」選「Only select repositories」，只勾 **meteoron**。
   - 按「Install & Authorize」。這是授權 Cloudflare 讀這個 repo，請自己確認畫面內容後再按。
4. 回到 Cloudflare，Repository 選 **meteoron**，Branch 選 **main**。
5. 其他欄位用預設值：
   - Build command：留空
   - Deploy command：`npx wrangler deploy`
   - Root directory：`/`
6. 按「Connect」（或「Save」）。

之後每次有新的 commit 推到 main，Cloudflare 會自動部署，在 Worker 的「Deployments」或「Builds」頁可以看到每次部署對應哪個 commit。

**你原本設定的 `CWA_API_KEY` 和 `MCP_SECRET` 會保留**，部署不會動到 Secrets，Claude 的連接器網址也不用改。

> `wrangler.toml` 裡的 `name = "cwa-mcp"` 必須和 Cloudflare 上的 Worker 名稱一樣，不然部署會失敗。如果你的 Worker 叫別的名字，把這一行改成那個名字。

### 確認部署成功

- Cloudflare：Worker 的「Deployments」（或「Builds」）頁最上面那筆應該是最新的 commit，狀態是成功。
- GitHub：repo 首頁 commit 旁邊會出現 Cloudflare 的勾勾（失敗是紅叉，點進去看紀錄）。
- 打開 Worker 網址，應該看到天氣頁面；問 Claude 一個天氣問題，確認連接器也正常。

### 部署後會有什麼不同

- Worker 首頁 `/` 以前只顯示「OK」，現在是天氣頁面。
- 以前在 Cloudflare 網頁編輯器貼上的程式，會被 repo 裡的版本取代。之後要改程式，請改 repo（或請 Claude 改），不要再到網頁編輯器改，不然下次部署會被蓋掉。

## 保護方式

資料 API 的網址是公開的，所以有三層保護：

1. **來源檢查**：只接受從本站頁面發出的請求（看 `Origin`、`Sec-Fetch-Site`、`Referer`）。其他網站不能直接嵌用。
2. **次數限制**：每個 IP 每分鐘最多 60 次（`wrangler.toml` 的 `RATE_LIMIT_PER_MIN`）。
3. **快取**：整理好的結果快取 5 分鐘，氣象署原始資料快取 2～10 分鐘。查詢只接受固定的縣市與鄉鎮名稱，所以不管多少人打開，打到氣象署的次數都有上限。

限制：有心人可以用程式偽造標頭，來源檢查只能擋掉一般的盜用，真正的上限靠次數限制和快取。

如果想用 Cloudflare 內建、跨機房的次數限制，把 `wrangler.toml` 最下面 `[[ratelimits]]` 那幾行的 `#` 拿掉再推上來（先確認你的方案支援 Rate Limiting）。

## 之後：自訂網域

**頁面和 Worker 用同一個自訂網域（建議）**

1. 網域要先在 Cloudflare 管理（Cloudflare 首頁「Add a domain」）。
2. Worker → 「Settings」→「Domains & Routes」→「Add」→「Custom domain」，填例如 `weather.你的網域`。
3. 不用改任何程式。頁面和 API 在同一個網址，來源檢查會自動通過；連接器網址也可以改用新網域（舊的 workers.dev 網址繼續可用）。

## GitHub Pages

頁面同時發佈在 `https://mjay-atm.github.io/meteoron/`，資料一樣向 Worker 拿，授權碼仍然只在 Cloudflare。

- 每次 main 有改到 `public/` 的 commit，GitHub Actions 會自動發佈（repo 的「Actions」頁看得到每次結果）。
- Worker 網址寫在 `.github/workflows/pages.yml` 的 `WORKER_URL`（只到網域，不含 `/mcp/` 那段）。
- Worker 只接受 `wrangler.toml` 的 `ALLOWED_ORIGINS` 列出的網址跨站呼叫，目前是 `https://mjay-atm.github.io`。
- 免費方案的 GitHub Pages 需要 repo 是公開的。repo 裡沒有任何授權碼或密碼。
- 第一次要在 repo 的「Settings」→「Pages」把「Source」選成「GitHub Actions」。

之後如果幫 GitHub Pages 設自訂網域，把那個網址加進 `ALLOWED_ORIGINS`。

## 開發與測試（有電腦時）

```sh
npm test                 # 用模擬的氣象署資料測試 API 和連接器
npx wrangler dev         # 本機執行；需要 .dev.vars 裡放 CWA_API_KEY（.dev.vars 不會進 git）
```

資料來源：中央氣象署開放資料平臺（F-D0047-091、F-D0047 鄉鎮三天預報、F-C0032-001、O-A0001-001、W-C0033-001/002、A-B0062-001）。

## 鄉鎮界線資料

各行政區地圖的界線來自內政部「鄉鎮市區界線（TWD97經緯度）」（政府資料開放平臺 dataset 7441，依政府資料開放授權條款第 1 版使用），
取自 [taiwan-atlas](https://github.com/dkaoster/taiwan-atlas)（MIT 授權）轉好的 `towns-10t.json`，
再用 `scripts/build-geo.mjs` 依縣市切開、簡化並轉成 SVG 路徑。東沙、南沙、釣魚臺等離縣市主體太遠的島嶼沒有畫；金門的烏坵、連江的東引放在右上角的小框。

重新產生（需要 topojson-client、topojson-simplify、polylabel@1）：

```
node scripts/build-geo.mjs node_modules/taiwan-atlas/towns-10t.json public/geo
```

## 版本號與快取

GitHub Pages 會快取頁面約 10 分鐘，所以發佈流程（`scripts/build-pages.mjs`）每次都自動產生版本號（commit 前 8 碼＋發佈時間），
寫進頁面的 `<meta name="app-version">` 和 `version.json`。頁面打開、從背景切回、按 ↻ 時，會不經快取讀 `version.json`，
版本不同就帶新的 `?v=` 重新載入，並保留選的縣市鄉鎮、畫面與分頁。同一個新版本 10 分鐘內只自動重載一次，避免快取還沒全部更新時一直重載；
讀不到 `version.json` 時頁面照常運作。Worker 直接提供的頁面沒有版本號，不做這個檢查。
