# metéōron

[繁體中文](#繁體中文) · [English](#english)

---

## 繁體中文

用中央氣象署開放資料做的天氣頁面，和 Claude 的「CWA-MCP」連接器放在同一個 Cloudflare Worker 裡。

- 每一頁最上方都有一行聲明：「資訊請以中央氣象署為準，本平台僅供參考」。它寫在頁面本身，資料還在載入或載入失敗時也看得到；往下捲會跟著內容離開畫面。
- 每一頁最下方有三個連結：「資料來源」（`/sources`）列出用到的每一種資料、用途和授權；「隱私政策」（`/privacy`）說明位置怎麼用、傳出和保留哪些內容、裝置上存了什麼、瀏覽器會連到哪些服務，以及聯絡方式；「問題回報」在新分頁打開這個 repo 的 [Issues](https://github.com/mjay-atm/meteoron/issues)，留言需要 GitHub 帳號。前兩頁都可以按左上角回到原來的頁面。
- 每個區塊是半透明的玻璃，透出後面不動的深藍色漸層；地圖和警特報的底不透明，顏色才不會變。每份清單最該注意的數字放在白底上：風力最強（6 級以上）、雨量最多（10 mm 以上）、降雨機率最高（50% 以上），同樣高的都標；雷達回波的最大值在 40 dBZ 以上也標。沒有到這個程度就不標。裝置設定成減少透明度或提高對比時，全部改成不透明的底。
- 打開頁面會詢問你的位置：預報取你所在的縣市和鄉鎮（依鄉鎮界線判斷），現況取離你最近的測站（在有氣溫觀測的測站裡挑，可能在隔壁鄉鎮或縣市）。用選單或地圖選地點時，現況取離那裡預報點最近的測站；位置回來之前已經選了地點，就留在選的地點。選過的地點記在這台裝置上；位置只在瀏覽器裡比對，不會傳出去。
- 入口、預報和觀測頁最上面的按鈕寫出目前的地點，也標出它是怎麼選的：手動選的填滿縣市和鄉鎮兩格，定位的填滿「定位」。打開頁面還在找位置時，以及第一次來、還沒選過地點時，都不填滿。填滿的按鈕和畫面上的地點同時換，換地點失敗時不變。
- 選縣市時先看整個縣市（全縣、全市），再用第二個選單或地圖選鄉鎮；觀測頁下方的縣市格子也一樣。換地點、換測站和重新整理時，原來的畫面會留到新資料到齊，再一次換過去。換地點超過 1.5 秒還沒到齊時先換地名，還沒到的數字只畫空的框，不放前一個地點的。鄉鎮的預報抓不到時，留在原本的地點並寫明原因。
- 資料還沒到時，不用等資料的部分先畫好：名稱、外框、刻度、圖例、日期和地圖的底圖。日期和時段照氣象署最新一報寫；新的一報快要發布、還不確定時先留空。這時沒有任何數字，「展開」也還不能按。等待超過約 0.4 秒時，會出現網站圖示的縮小版（尾巴較短、角度較平），反覆一筆寫出再擦掉，表示正在載入：在還沒到的區塊上，入口頁則在「預報」和「觀測」的標題旁，各自的資料到了就消失；兩張卡片都到齊、還在找你的位置時，改放在上方按鈕下面。它不佔位置，裝置設定成減少動態效果時靜止不動，螢幕閱讀器會讀出正在載入什麼。載入失敗和沒有資料仍然用文字寫明。
- 入口頁列出所選縣市的警特報：颱風、豪（大）雨、陸上強風、濃霧、低溫特報和高溫資訊。平常只有標題（名稱、燈號、結束時間），按標題右邊的資訊鈕（或標題本身）展開氣象署的原文，再按一次收合。豪（大）雨、強風、低溫和高溫有逐鄉鎮的燈號：標題寫所選鄉鎮的燈號，圓點用同一個顏色；所選鄉鎮不在發布範圍的特報不顯示，沒選鄉鎮時整個縣市的都顯示；過了結束時間的特報也不顯示；展開後另外列出縣市內各燈號的鄉鎮。白色圓點表示沒有鄉鎮資料可用，這時縣市有特報就會顯示：颱風、濃霧，或氣象署的鄉鎮資料和目前這則特報不是同一次發布。
- 入口頁的預報卡片有八格，是所選鄉鎮的預報（沒選鄉鎮時是縣市的）：上排是今早、今晚、明早、明晚，下排是從後天起的四天。「早」是 06:00 到 18:00，「晚」是 18:00 到隔天 06:00，一天是 06:00 到隔天 06:00。每一格左邊由上到下是名稱、天氣圖示和降雨機率，右邊是最高溫、膠囊和最低溫；八格共用一個刻度，顏色同研究頁。一天的圖示是白天的天氣，降雨機率取白天和晚上較高的；氣象署沒有給機率的寫「-」。中午過後「今早」改寫「下午」；今天白天過了之後，後面的日子往前遞補；過了午夜，昨晚剩下的時段不列出。
- 入口頁的觀測卡片用四個小圖畫出測站的讀數：溼度是圓環；風是羅盤，箭頭指向風吹去的方向，大小和顏色同其他頁的風級圖例；今日雨量是水滴，依氣象署雨量圖的分級，雨越多水位越高、藍色越深；氣壓是過去 24 小時的曲線，刻度至少涵蓋 8 hPa。氣壓是測站所在高度的氣壓，沒有換算成海平面，所以山上的測站低很多。每 10 分鐘更新的自動測站只在整點報氣壓，這時用同一個測站最近一次整點的值（2 小時內），並標出是幾點的，觀測頁和預報頁的讀數也一樣；沒有就寫「-」，曲線缺的時段留空。
- 預報頁的現況和觀測頁所選測站的現況用同一組圖，固定 11 項。氣溫右邊是今日最高溫和最低溫，以及出現的時間；下面九格是溼度、雨量、氣壓（畫法同入口頁的卡片），風勢、最大十分鐘平均風、最大陣風各一個羅盤，以及紫外線指數、能見度和日照。紫外線指數是弧形刻度，依氣象署的五個等級上色（從 0、3、6、8、11 起）；能見度是前後四層山，3、11、21 公里起各多看得到一層；日照是太陽，一道光芒代表 1 小時。測站沒有的項目只寫「-」，不畫圖；讀數是 0 時照樣畫圖。預報頁的現況收合時，留下天氣、氣溫和今日最高、最低溫。
- 預報頁的各行政區地圖可切換天氣狀況、溫度、降雨機率、雨量、未來 1 小時雨量和風勢。風勢的箭頭指向風吹去的方向，數字是風速（m/s），底色依風級分六階；氣象署的一週預報最強只寫到 ≥11 m/s（≥6 級）。新北市西側 11 區太小，全市地圖上只畫顏色並用藍框圈起來，點一下就放大，看每一區的名稱和數值。
- 「未來每三小時」圖表有溫度、降雨機率和風勢。風勢是平均風，不是陣風，圖例開頭有標明；每個時段一個箭頭，指向風吹去的方向，大小和顏色依蒲福風級：5 級以下空心；6、7 級較大、黃色系；8 級以上最大、紅色系，風級越高顏色越深，12 級以上同一色。氣象署的三天預報最強也只寫到 ≥6 級，用 6 級的黃色表示，所以目前不會出現 7 級以上的顏色。
- 「預報雨量」列出鄉鎮在每個時段的累積雨量（mm）：未來 1 小時、未來 48 小時每 12 小時一段，陸上颱風警報期間另有每 6 小時一段。大字是區內最大雨量，下面是整區平均；沒選鄉鎮時列出縣市裡最大的鄉鎮。地圖的雨量顏色和分級同氣象署的定量降水預報圖，並可切換兩種畫法：「各區最大雨量」每個鄉鎮一個值；「雨量分布」依氣象署的資料把雨區重新畫成色塊，疊上鄉鎮界線，縣市外的部分畫得較淡。不到 0.5 mm 和原圖一樣是白色，只塗在陸地上；沒有資料的地方是深灰色。地圖選單裡的「未來 1 小時雨量」直接顯示雷達外延的下一個小時；這一小時結束或資料讀不到時，地圖會說明，不換成別的時段。算法見[預報雨量的算法](#預報雨量的算法)。
- 觀測頁把縣市裡的每個測站畫在鄉鎮地圖上，點測站看它的讀數和歷史（溫度、溼度、風、雨量、氣壓、日照、紫外線；24 小時到 30 天）。風同時有平均風和陣風：24 小時的圖，約 500 個自動站有每 10 分鐘的陣風，其他測站是每小時的最大陣風；3 天以上都畫每小時的最大陣風。圖上寫明是哪一種，沒有陣風的時段留空。平均風每小時一筆，所以每 10 分鐘的陣風會畫到比它更新的時間。
- 測站的天氣描述照氣象署的原文，但每 10 分鐘更新的自動測站會先用較新的雨量推測有沒有下雨，見[測站天氣的推測](#測站天氣的推測)。推測的描述旁邊有資訊鈕，按了說明依據和時間；入口頁的說明在最上面的資訊鈕裡。
- 研究頁（網址結尾是 `/lab`）比較任意幾個行政區的未來一週，不限縣市。風勢、降雨、溫度各一組圖，每個行政區一列，同一組共用同一個刻度。每一天的寬度都一樣，從 06:00 到隔天 06:00，後半天是晚上，所以三組圖的同一天在同一個位置；已經過去的時段留白。過了午夜，最前面是半天寬的「凌晨」（到 06:00），和今天共用一個日期；氣象署約 05:00 更新預報後就沒有這一欄。每一組圖的標題下面有一列星期和日期，左邊是單位，捲動時留在畫面上方。點圖或左右滑動，每一列的圖上都寫出那個時段的數值。畫面最上面寫出選的是哪一段，跟著畫面中間（或剛點過）的那組圖：風勢、降雨寫「白天」「晚上」，「‹ ›」一次換半天；溫度寫「整天」，一次換一天，只剩半天預報的那天才寫「晚上」或「白天」。鄉鎮在陸上強風特報的範圍裡時，它的風勢箭頭上方多一條橫條，涵蓋特報的時段，裡面寫黃燈、橙燈或紅燈；點了其中的時段會改寫燈號的意思（例如橙燈是平均 9 或陣風 11 級以上）。鄉鎮預報最強只寫到 ≥6 級，燈號補上可能更強的風；它是整段時間的最高燈號，不是每個時段的預報。特報結束就消失；讀不到特報或鄉鎮燈號時，標題下面會寫明。溫度每天畫一條膠囊，從當天最低到最高，兩條線分別連起每天的最高和最低，線之間填上同色的淡漸層；平時只寫一週的最高和最低（有幾天相同時寫在最早的那天），點了才寫那一天的，當晚到隔天 06:00 都算同一天。降雨用標題旁的三個按鈕切換：「未來1小時」每區一條橫條，清單中最大的一區是滿條，其餘按比例；「未來一週」是每 12 小時的雨量，打開時先顯示這個；「機率」是降雨機率。「未來1小時」的顏色依雨量分級；另外兩種的長條只用一種藍色，越高越亮，其中雨量的高度依分級，不是等比例。一週的雨量依序取定量降水預報圖、3 公里區域模式、全球模式，長條上方標出每一段用的是哪一種。雨量每段是 08:00–20:00 或 20:00–08:00，比風勢、溫度和機率晚 2 小時，一樣放在那天的白天或晚上。氣象署沒有預報的時段畫斜線，不當成 0。圖例、各產品的時間解析度、模式的起算時間和資料來源收在資訊鈕裡，按了才展開。行政區清單選完就收合，選過的行政區記在這台裝置上。
- 研究頁最上面是「雷達回波」，氣象署每 10 分鐘更新一次。打開時顯示全臺，有位置時用圖釘標出你在哪裡；按「所在地」切換到你周圍 40×40 公里，選單可切換到任一個選過的行政區（整區加上周圍，至少 20×20 公里）。按了「所在地」但沒有位置，或你的位置附近沒有雷達資料時，顯示全臺並說明原因。每格約 1.3 公里，照原始格點畫，不內插；顏色和分級同氣象署的雷達圖，0 dBZ 以下不上色；圖上方寫範圍內的最大值，沒有回波時是 0 dBZ；沒有資料的地方是灰色，整個範圍都沒有時寫「沒有雷達資料」，不和「沒有回波」混在一起。頁面一次載入整份網格，在裝置上取要顯示的範圍，所以切換不用等，你的位置也不會傳出去。
- 雷達回波的 ‹ › 每次移動 10 分鐘，最早到 24 小時前，範圍不變；↻ 回到最新。過去的回波按到時才從氣象署的歷史 API 讀取，讀過的由 Worker 保存一天。畫面上的時間一定是圖的觀測時間：載入中保留原來的圖和時間，氣象署沒有檔案的時間寫明沒有資料，不用別的時間代替。
- 雷達回波下面是「衛星雲圖」，由向日葵九號衛星的資料畫成，打開時是全臺的「真實色」。用按鈕選三種畫法：「真實色」白天由藍、綠、紅光合成，接近肉眼看到的顏色；晚上改畫紅外光，用紅色標出可能的低雲或霧，見[真實色雲圖](#真實色雲圖)。「色調強化」和「紅外光」畫的是頻道 13（10.4 微米紅外線）的**亮溫**，也就是雲頂的溫度，沒有雲的地方是地面或海面的溫度，**不是氣溫**，圖例上直接標明：「色調強化」的顏色拿氣象署的色調強化雲圖和同一次掃描的亮溫比對得出，換色的溫度可能差約 0.5°C；「紅外光」平常是灰階，-20°C 以下才上色。畫法只在你按按鈕時改變，不會自動切換。按鈕切換三個範圍：「全臺」約 540×540 公里；「所在地」是你周圍 40×40 公里；「東亞」約 3300×3300 公里。選單可切換到任一個選過的行政區。除了東亞，每個範圍都和雷達回波完全相同，臺灣在兩張圖上的位置和大小也一樣，方便比較。沒有位置時先顯示全臺，人在臺灣附近以外時先顯示東亞，並說明原因。每 10 分鐘一張（衛星每天 10:40 和 22:40 不觀測），資料平常來自 NOAA，它太久沒更新時改用氣象署的；觀測時間下面寫明這張圖的來源，見[衛星雲圖的資料來源](#衛星雲圖的資料來源)。圖上方寫觀測時間、距離現在多久和範圍內的最低亮溫，超過 75 分鐘還沒有更新時會寫明是舊的。‹ › 和雷達回波一樣，每次移動 10 分鐘，最早到 24 小時前，↻ 回到最新；兩張圖的時間各自切換，調到同一個時間就能比較。沒有觀測或資料不完整的時間寫「沒有衛星雲圖」，不用別的時間代替。圖照原始觀測點畫，不內插：臺灣附近每點約 2 公里，放大後看得到一格一格；東亞每兩點取一點。真實色白天在臺灣附近每點約 0.5 公里，晚上 2 公里，東亞都是 4 公里。衛星從東南方斜看臺灣，高雲在圖上的位置會偏西北，雲頂 10 公里高約偏 7 公里。沒有資料的地方畫斜線。這個區塊離畫面不到一個螢幕高時就載入臺灣的檔案，亮溫約 50 KB，真實色約 0.7 MB；東亞選了才載入，亮溫約 250 KB，真實色約 0.6 MB；全臺、所在地和行政區用臺灣的檔案，在裝置上取範圍，你的位置不會傳出去。
- 每次打開都向氣象署抓最新資料：縣市一週與今明 36 小時預報、鄉鎮逐三小時與一週預報、預報雨量、最近測站的觀測、天氣警特報、日出日沒。入口頁最上面的按鈕下面有一行時間：日期寫在最前面，不在同一天的時間另外寫出日期；其中「更新於」是畫面上最早載入的那份資料的時間；資料超過 5 分鐘時，換地點或按「定位」會全部重新載入。
- 可以裝到手機主畫面，打開時沒有網址列。第一次打開入口頁時，警特報下面有安裝說明：Android 上按「安裝」會跳出瀏覽器的安裝視窗，瀏覽器還沒提供時（Chrome 要在頁面上點過一下並停留 30 秒）改列出選單裡的步驟；iPhone 和 iPad 只能從瀏覽器的分享選單加入，所以列出步驟；在 LINE 裡打開時，先改用手機的瀏覽器。關閉後不再自動出現，之後在右上的資訊鈕裡還找得到。
- 連不上網路時，頁面照樣打開，顯示這台裝置最後一次載入的預報，並寫明載入的時間。看過的縣市和鄉鎮最多留 7 天，已經過去的時段不顯示。**警特報和觀測不保留**，以免把舊的當成現在的；恢復連線後會自動重新載入。網頁本身每次都先向網路要新的，所以不會停在舊版。iPhone 主畫面上的 metéōron 和 Safari 分開存資料，裝好後要先連線打開一次，才能離線使用。
- 氣象署授權碼只存在 Cloudflare 的 Secret 裡，不在這個 repo、不在頁面，也不會出現在任何回應裡。

### 網址

| 網址 | 內容 |
|---|---|
| `https://mjay-atm.github.io/meteoron/` | 天氣頁面（GitHub Pages） |
| `https://cwa-mcp.<你的名稱>.workers.dev/` | 同一個天氣頁面（Worker 直接提供） |
| `…/lab` | 研究頁，接在上面兩個網址後面 |
| `…/sources`、`…/privacy` | 資料來源和隱私政策，同樣接在後面 |
| `…/gust-log` | 每 10 分鐘陣風檔案的請求紀錄，同上；頁面上沒有連結 |
| `/api/overview` | 全台各縣市預報、觀測、警特報（頁面用） |
| `/api/town?county=桃園市&town=桃園區` | 鄉鎮逐三小時預報、附近測站、日出日沒（頁面用） |
| `/api/towns?county=桃園市` | 縣市內各鄉鎮的一週逐 12 小時預報（各行政區地圖用） |
| `/api/rain?county=桃園市` | 縣市內各鄉鎮每個時段的預報雨量（頁面用）；加上 `&map=1` 另外附上雨量分布的輪廓，`&week=1` 另外附上數值模式一週的雨量 |
| `/api/radar` | 最新一次雷達回波的整份網格，壓成文字，格式見 `src/echo.js`；加上 `time=2026-12-26T21:50:00%2B08:00` 為最近一天內某個時間的回波，`v` 為 `null` 表示氣象署沒有那個時間的檔案（研究頁用） |
| `/api/clouds?area=asia` | 最新一張紅外線雲圖的亮溫，`area` 是 `asia` 或 `taiwan`：第一行是 JSON（時間、來源、範圍、最低亮溫），後面每一點一個位元組，格式見 `src/clouds.js`；加上 `&time=2026-12-27T05:20:00%2B08:00` 是一天內那個時間的，沒有雲圖時只有第一行（研究頁用） |
| `/api/clouds?area=taiwan&look=colour&time=…` | 那個時間的真實色雲圖，一定要給時間：第一行是 JSON，後面是每一點的亮度和兩種色差，格式見 `src/truecolour.js`；沒有圖時只有第一行；`marks` 是 `false` 代表這次無法標出夜間的低雲（研究頁用） |
| `/api/stations?county=桃園市` | 縣市內每個測站的目前觀測（測站地圖用） |
| `/api/points` | 全台有氣溫觀測的測站代碼與位置（頁面用來在裝置上挑最近的測站） |
| `/api/history?station=467050` | 一個測站最近 31 天的逐時觀測，`gs`、`gd`、`ga` 是整點前一小時的最大陣風、風向和早幾分鐘發生；`g10` 是最近約一天每 10 分鐘的陣風，沒有的測站是 `null`（頁面用） |
| `/api/pressure?county=桃園市` | 縣市內每個測站最近 24 小時的逐時氣壓，從 `from` 起每小時一個值，沒有存到的是 `null`（入口頁用） |
| `/api/gust-log` | 每 10 分鐘陣風檔案的請求紀錄，格式見 `src/gust-log.js`（`/gust-log` 用） |
| `/api/winds` | 存下來的風預報清單；加上 `?towns=<id>&kind=3h`（或 `12h`）是某一次鄉鎮預報，`?model=<id>` 是某一次模式預報，格式見 `src/winds.js`（頁面不用，直接打開網址就能看） |
| `/mcp/<MCP_SECRET>` | Claude 連接器 |

連接器提供的工具：`township_forecast`（鄉鎮預報）、`county_forecast_36h`（縣市今明 36 小時）、`current_observation`（即時觀測）、`weather_warnings`（警特報）、`cwa_raw_query`（任意資料代碼）。

### 檔案

```
public/index.html   天氣頁面（HTML、CSS、JavaScript 都在這一個檔案）
public/_headers     頁面的安全標頭
public/geo/         各縣市鄉鎮界線（地圖和定位用，每個縣市一個小檔）和雲圖用的海岸線（coast.json）
public/icons/       圖示，icon.svg 是原稿，PNG 由它轉成
public/manifest.webmanifest  裝到主畫面時的名稱、圖示和顏色
public/sw.js        連不上網路時打開頁面（service worker）
public/gust-log.html、.js  陣風檔案的請求紀錄頁
src/index.js        Worker 進入點：分流到頁面、資料 API、連接器
src/api.js          頁面用的資料 API（來源檢查、次數限制、快取）
src/archive.js      逐時觀測和每 10 分鐘陣風的存檔（Durable Object）
src/gusts.js        讀取 QPEplus 每 10 分鐘的陣風檔案
src/gust-log.js     把對 QPEplus 的請求紀錄整理成 /gust-log 的內容
src/rain.js         判讀雨量圖和網格，算出各鄉鎮的預報雨量，也保存雷達回波（Durable Object）
src/pictures.js     讀取、保存和預先讀好衛星雲圖（同一種 Durable Object）
src/echo.js         讀取雷達回波網格，壓成文字
src/clouds.js       讀取 NOAA（HDF5）和氣象署（HDF4）衛星檔案的亮溫，切出頁面要的範圍
src/truecolour.js   讀取 NOAA 衛星檔案的可見光和紅外光，算出真實色雲圖
src/shared.js       rain.js 和 pictures.js 共用的程式
src/model.js        讀取數值模式檔案（GRIB2）裡的雨量和風
src/winds.js        保存氣象署的風預報，之後和觀測比對（Durable Object）
src/rain-points.js  各鄉鎮的取樣點，由 scripts/build-rain-points.mjs 產生
src/contours.js     把網格變成各級雨量的輪廓（雨量分布用）
src/mcp.js          Claude 連接器（MCP）
src/cwa.js          氣象署 API 用戶端與資料整理（兩邊共用）
test/               用模擬資料的測試（npm test）
scripts/build-pages.mjs        產生 GitHub Pages 版頁面和 /lab、/sources、/privacy、/gust-log（加上 Worker 網址、版本號和安全政策）
scripts/csp.mjs                計算頁面程式的雜湊，更新 public/_headers（npm run csp）
scripts/build-geo.mjs          產生 public/geo/ 的界線檔（界線資料更新時才需要重跑）
scripts/build-coast.mjs        產生 public/geo/coast.json（雲圖的範圍改變時才需要重跑）
scripts/build-rain-points.mjs  產生 src/rain-points.js（界線資料或雨量圖的版面改變時才需要重跑）
.github/workflows/pages.yml    GitHub Pages 自動發佈
.github/workflows/test.yml     每次推送和 PR 都跑測試，並試建 Worker（不部署）
wrangler.toml       Cloudflare 部署設定
```

### 第一次設定：讓 Cloudflare 從 GitHub 自動部署（用 iPhone 就可以）

Cloudflare 的畫面偶爾改版，按鈕名稱可能略有不同。用 Safari 開，畫面太擠可以橫向。

1. 登入 https://dash.cloudflare.com ，打開「Workers & Pages」（可能在「Compute」底下），點現有的 Worker **cwa-mcp**。
2. 進「Settings」，找到「Build」區塊，按「Git repository」旁邊的「Connect」。
3. 選「GitHub」。第一次會跳到 GitHub 要你安裝 Cloudflare 的 GitHub App：
   - 帳號選你自己的。
   - 「Repository access」選「Only select repositories」，只勾 **meteoron**。
   - 按「Install & Authorize」。這是授權 Cloudflare 讀這個 repo，請自己確認畫面內容後再按。
4. 回到 Cloudflare，Repository 選 **meteoron**，Branch 選 **main**。
5. 其他欄位用預設值：
   - Build command：留空（`wrangler.toml` 會在部署前跑 `npm test`）
   - Deploy command：`npx wrangler deploy`
   - Root directory：`/`
6. 按「Connect」（或「Save」）。

之後每次有新的 commit 推到 main，Cloudflare 會先跑測試，通過才部署；測試沒過時維持原本的版本。在 Worker 的「Deployments」或「Builds」頁可以看到每次部署對應哪個 commit。

部署不會動到 Secrets，原本設定的 `CWA_API_KEY` 和 `MCP_SECRET` 會保留，連接器網址也不用改。程式一律改 repo，不要在 Cloudflare 的網頁編輯器改，否則下次部署會被蓋掉。

對外只有目前部署的版本，個別版本沒有自己的網址（`wrangler.toml` 的 `preview_urls = false`）。

> `wrangler.toml` 裡的 `name = "cwa-mcp"` 必須和 Cloudflare 上的 Worker 名稱一樣，不然部署會失敗。

#### 確認部署成功

- Cloudflare：Worker 的「Deployments」（或「Builds」）頁最上面那筆應該是最新的 commit，狀態是成功。
- GitHub：commit 旁邊會出現 Cloudflare 的勾勾（失敗是紅叉，點進去看紀錄）。
- 打開 Worker 網址應該看到天氣頁面；問 Claude 一個天氣問題，確認連接器也正常。

### 逐時觀測存檔

氣象署開放資料只有有人氣象站提供過去 30 天的逐時資料，其他測站只有短期的過去檔案，所以由 Worker 自己存：

- **排程**：每小時第 5 到 40 分，每 5 分鐘向氣象署查一次，存下全台每個測站的整點觀測（溫度、濕度、風、陣風、氣壓、雨量、紫外線、日照）。多數測站都過了整點後，那個小時就不再查。
- **過去檔案**：每小時再從[短期過去資料下載 API](https://opendata.cwa.gov.tw/dist/opendata-history-swagger.html) 取全測站的整點檔（O-A0001-001），只補存檔裡缺的溫度、濕度、風、陣風、氣壓和雨量，例如開始存檔之前或排程漏掉的小時。檔案裡沒有日照和紫外線。氣象署的文件沒寫檔案保留多久，所以先補最近 24 小時，清單裡更早的檔案再每小時補一個。
- **有人氣象站**：另外從 C-B0024-001 補過去 30 天。氣象署隔一兩天才公布，公布後以公布的數值為準；它的風向只有 16 方位，已存的度數會保留。它沒有陣風。
- **每小時陣風**：開放資料的陣風是上一個整點小時內的最大值，10 分鐘資料集裡的也是每小時才更新，所以整點觀測裡的就是前一小時的。發生時間不在那一小時內或沒有時間的不存。
- **每 10 分鐘陣風**：約 500 個自動站另外取自氣象署 [QPEplus](https://qpeplus.cwa.gov.tw/pub) 網站的「自動氣象站」圖層，每 10 分鐘一個檔案。2026-12-29 19:00 比對，6 筆的最大值和開放資料的每小時陣風在 78 個測站都相同。它們也用來補每小時的最大陣風；測站缺其中幾筆時，用有的那幾筆。
- **對 QPEplus 的請求**：網站建議不要自動擷取，所以原則上每 10 分鐘取一個檔案，兩次請求至少隔 5 分鐘，開啟頁面不會產生請求。從網站的回應看不出檔案何時寫好，所以存檔逐步試：先在觀測後 30 分鐘取，每取到一個，下一個就早 1 分鐘。第一次取不到時退回 1 分鐘並停在那裡，之後累計取到 144 個（約一天）才再試早 1 分鐘。偶爾一個檔案較晚不改變時間：每次準時卻取不到扣掉 36 個，不夠扣才退回 1 分鐘。太早取的檔案可能還沒寫完：測站比平常少超過 3%，或剛停在一個新的時間時，同一個檔案滿 30 分鐘後再讀一次補齊；多出超過 1% 的測站就退回 1 分鐘。取不到的檔案不會耽誤下一個：5 分鐘後再取一次，仍沒有就照常取下一個，它則在後面的檔案之間補取，間隔 10、20、40 分鐘，之後每小時一次，超過 3 小時放棄。連續 4 次失敗（通常是 3 個檔案）才暫停，等待時間從 10 分鐘起加倍，最久 6 小時，恢復前不提早取。被拒絕（HTTP 401、403、429、451）就停一天，之後從 30 分鐘重新開始。上線前的檔案不補。`wrangler.toml` 的 `QPEPLUS_GUSTS` 改成 `off` 就不再向該網站請求，頁面改用每小時陣風。
- **請求紀錄**：每次向 QPEplus 請求都記下時間、哪個檔案、結果、測站數和等候時間，保留 31 天，在 `/gust-log` 可以看。那裡列出取不到的檔案後來怎麼補、下一個檔案有沒有準時，以及拒絕、暫停、測站偏少和不正常的間隔。紀錄裡沒有訪客的資料，寫不進去也不影響陣風。
- **缺測**：每一筆都是該測站自己的資料。沒有觀測就留空，不補值，也不取用其他測站。
- **每小時雨量**：用測站的「過去 1 小時雨量」；沒有這項的測站，用它自己的當日累積雨量相減，前一小時缺資料時留空。

資料存在一個 Durable Object 的 SQLite 裡，保留 400 天，每 10 分鐘的陣風保留 31 天。綁定、建立和排程都寫在 `wrangler.toml`，部署時自動完成，不用在 Cloudflare 另外設定。以約 900 個測站計，每天約寫入 5 萬 5 千筆，在免費方案的 10 萬筆以內；每 10 分鐘的陣風把全部測站寫成一筆，因此一天只有約 150 筆，請求紀錄幾百筆。

### 風預報的存檔

為了知道哪一種預報的風最接近實測，特別是 3、4、5 級，要拿過去的預報和觀測比對。氣象署每次發布都會換掉舊檔，所以由 Worker 先存下來，頁面還不顯示這些資料：

- **鄉鎮預報**：全臺 368 個鄉鎮市區的風速、蒲福風級和風向，照氣象署的寫法存，包括 3 天預報（逐 3 小時）和 1 週預報（逐 12 小時）。讀的是全臺一份的壓縮檔 F-D0047-093，每次發布讀一次，約 5 MB；沒有更新時只問一聲。
- **3 公里區域模式**（M-A0064）：離地 10 公尺的風，每 6 小時算一次，從 6 到 84 小時每 6 小時一筆。存臺灣周圍整個範圍的網格，之後可以取測站最近的一格，也可以取鄉鎮裡最強的一格。每次約讀 42 MB，存 0.6 MB。
- **ECMWF 的預報不存**：它的公開資料一直保留過去每一次預報，比對時直接讀。
- **排程**：和觀測存檔同一個排程，等其他工作做完才開始，開啟頁面不會產生請求。模式的檔案每次排程讀 4 個，記憶體用得少。讀取失敗只記下來，不影響其他功能。

資料存在第三個 Durable Object，保留 35 天，約 80 MB，過期自動刪除。觀測的平均風和陣風在[逐時觀測存檔](#逐時觀測存檔)裡，保留得更久。`wrangler.toml` 的 `KEEP_WINDS` 改成 `off` 就不再讀取，已存的到期後刪除。

### 測站天氣的推測

氣象署的天氣描述比雨量晚約 5 分鐘公開，所以剛下雨或剛停時，描述還是 10 分鐘前的。比對 2026-12-29 19:00 到 19:30 的檔案：322 個每 10 分鐘更新的自動測站，描述寫「有雨」的，都是該站過去 10 分鐘測到雨的，沒有例外；用前一次的描述加上新的雨量，也都推得出下一次有沒有「有雨」。所以：

- **天空狀況**（晴、多雲、陰）沿用氣象署最近一筆描述。
- **有沒有雨**看同一個測站較新的 10 分鐘雨量（O-A0002-001）：大於 0 寫「有雨」（取代「有靄」「有霧」「有霾」），0 就拿掉「有雨」。不用其他測站，也不用雷達。
- 氣象署同一時間的描述進來後，照原文顯示。
- 只改描述和圖示，其他觀測值留在自己的觀測時間。
- **不推測的情況**：有人氣象站（代碼 46 開頭，不一定符合這個規則）和每小時更新的測站；描述裡有雷、雪等雨量看不出來的現象；雨量缺測；雨量不比描述新、比描述新超過 30 分鐘，或已經是 30 分鐘前的。

多數雨量計每 0.5 mm 記一次，所以雨很小時，氣象署的描述和這裡的推測都可能沒有「有雨」。

### 預報雨量的算法

| 時段 | 氣象署資料 | 說明 |
|---|---|---|
| 未來 48 小時，每 12 小時 | F-C0035-015、-017、-023、-024 | 定量降水預報圖。只有圖片，所以從顏色讀回分級，結果是範圍，例如 10–15 mm |
| 未來 1 小時 | F-B0046-001 | 雷達回波外延的約 1.3 公里網格，每 10 分鐘更新 |
| 未來 48 小時，每 6 小時 | F-C0041-001 到 -008 | 約 5 公里網格，只在陸上颱風警報期間發布 |

把網格變成一個鄉鎮一個值：

1. 每個鄉鎮用相距約 300 公尺的點鋪滿，也就是雨量圖的像素（`src/rain-points.js`）。
2. 每一點取它在雨量圖上的分級；網格資料則用周圍四個網格點內插。
3. 最大雨量是這些點的最大值，平均雨量是這些點的平均。

所以比一個網格還小的鄉鎮也有值，網格只沾到邊的鄉鎮也不會直接套用整格的雨量。

「雨量分布」用同一份資料，不貼氣象署的圖片：雨量圖取每個像素的分級，界線蓋住的像素補上旁邊最多的分級；網格資料用上面第 2 步的內插。再描出每一級的輪廓，由頁面畫成色塊。雨量圖的輪廓略微修圓，去掉像素的鋸齒，邊緣約有半個像素（150 公尺）的誤差。

- **準確度**：網格的值代表一整格，局部的雨可能更大。在雨量圖上，一個分級至少要有 3 個點（約 0.25 平方公里）才算數，避免雜點決定最大值。
- **判讀**：每張圖先核對色階、界線位置和圖上寫的時間，任何一項不符就不採用，不猜。氣象署不預報 0.5 mm 以下的雨量，圖上沒有顏色的地方顯示 `<0.5`。
- **沒有資料**：顯示「—」。F-B0046-001 的「沒有雨」和「沒有資料」是同一個代碼，所以對照同一套網格的過去 1 小時雨量（O-B0045-001）分辨。雨量圖沒有畫烏坵鄉。
- **執行**：有人打開預報頁時才向氣象署問檔案有沒有更新，最多 2 分鐘一次，不需要授權碼。結果存在第二個 Durable Object；綁定和建立寫在 `wrangler.toml`，部署時自動完成。
- **記憶體**：雨量和雷達回波共用這個 Durable Object（雲圖有自己的，見[雲圖的讀取和保存](#雲圖的讀取和保存)），展開一個檔案要 10 到 30 MB，而 Cloudflare 的上限是 128 MB。超過時它會重新啟動，正在等的請求全部失敗。所以大檔案輪流讀取，一次一個；檔案小的模式同時讀兩個。測試會在 Cloudflare 的執行環境裡同時要求所有資料，檢查用量。
- **中斷時**：Durable Object 中途中斷，Worker 等 1 到 2 秒自動再問一次，還是失敗才回報錯誤。頁面在下次切換地點或頁面，或按 ↻ 時會再問。

研究頁的一週雨量再加上氣象署的兩個數值預報模式，都是每 6 小時算一次：

| 模式 | 氣象署資料 | 說明 |
|---|---|---|
| 區域模式 | M-A0064 | 3 公里網格，算到 84 小時，用得到約三天 |
| 全球模式 | M-A0060 | 0.25 度（約 25 公里）網格，用到 192 小時，接在區域模式之後 |

- **順序**：每個 12 小時時段（08–20、20–08 時）取第一個有值的來源：定量降水預報圖、區域模式、全球模式。未來 1 小時（F-B0046-001）另外寫成數字，因為 1 小時和 12 小時的雨量不能放在一起比。颱風警報期間的 6 小時網格不用在這裡，同樣時段有 12 小時的雨量圖。
- **算法**：檔案裡是起算到該小時的累積雨量，前後相減就是時段的雨量，再照上面的步驟換成鄉鎮的值。每個檔案有 60 或 180 MB，所以只讀雨量那 1.5 到 2 MB。
- **意義**：這是模式算出來的結果，不是氣象署的鄉鎮預報。全球模式的一格常比一個鄉鎮大，相鄰的鄉鎮會很接近。
- **執行**：存觀測的排程順便看有沒有新的一次，有就先讀好。檔案的格式或網格和預期不同時不採用，由下一個來源補上。

如果氣象署改了雨量圖的版面，12 小時雨量會停止更新，Cloudflare 的紀錄會寫出是哪一項不符。這時要更新 `scripts/build-rain-points.mjs` 的 `ZONES` 和 `src/rain.js` 裡的核對值，再重新產生取樣點（不需要另外安裝套件）：

```sh
node scripts/build-rain-points.mjs node_modules/taiwan-atlas/towns-10t.json
```

### 衛星雲圖的資料來源

兩個來源是向日葵九號的同一次觀測，都是公開檔案，不需要授權碼：

| 來源 | 資料 | 觀測後多久公開 |
|---|---|---|
| NOAA | AHI-L2-FLDK-ISatSS，[AWS 上的公開資料](https://registry.opendata.aws/noaa-himawari/)。整個地球分成 88 塊，讀涵蓋東亞和臺灣的 16 塊，共約 5 MB | 約 15 分鐘 |
| 氣象署 | O-A0043-004，只讀亮溫的部分，約 5.7 MB | 約 50 分鐘，有時停好幾個小時 |

- **順序**：`wrangler.toml` 的 `CLOUD_FIRST` 決定先用哪一個（`noaa` 或 `cwa`）。先用的那個最新一張超過 40 分鐘（NOAA）或 75 分鐘（氣象署）時，才再問另一個。
- **時間不倒退**：只有觀測時間較新的圖才會換上，所以換來源時不會跳回較早的時間。兩邊都沒有更新時，保留最後一張和它的時間，頁面會寫明是舊的。
- **不完整的觀測**：NOAA 的 16 塊沒有到齊，或衛星沒有觀測（每天 10:40 和 22:40）時，最新的圖用前一次完整的觀測，不拼湊。
- **核對**：2026-12-27 03:20 的觀測，兩個來源在東亞範圍內的位置相同，亮溫最多差 0.08°C。
- **執行**：見[雲圖的讀取和保存](#雲圖的讀取和保存)。檔案的格式和預期不同時不採用。
- **標示**：衛星屬於日本氣象廳（JMA），NOAA 和 JMA 要求使用者標明來源。頁面上的圖把亮溫取整數再上色，不是原始資料；NOAA 和 JMA 沒有為本站背書。

### 真實色雲圖

- **資料**：同一個 NOAA 資料夾裡的頻道 1（藍）、2（綠）、3（紅）、4（近紅外光），晚上用頻道 13（10.4 微米）和 7（3.9 微米），公開時間都和亮溫相同。氣象署沒有公開藍光和綠光，所以沒有備用來源。最新一次觀測還沒有真實色，或暫時讀不到時，頁面顯示前一張，最多往前 1 小時，時間照那張圖的寫；都沒有時頁面會寫明。
- **顏色**：先除以太陽高度，再扣掉空氣散射的光（Vermote 和 Tanré 1992 年的公式，NASA 的真彩圖也用它）。衛星的綠光頻道偏藍，所以混入紅光和近紅外光，比例取自 Murata 等人 2018 年的論文；最後讓厚雲呈白色，再用 NASA 真彩圖的亮度曲線。
- **夜間**：沒有陽光的地方改畫 10.4 微米的亮溫：16.6°C 以上是黑色，越冷越白。小水滴組成的雲在 3.9 微米看起來比較冷，冷 1.4 度以上開始變紅，冷 5.5 度以上最紅；低於約 -21°C 時 3.9 微米的雜訊大，紅色逐漸取消。灰階和紅色的深淺都從氣象署 2026-12-27 20:00 的真實色雲圖量出來。太陽在地平線到約 8.6 度高之間，夜間和白天的圖逐漸交替。
- **紅色的意思**：可能有低雲或霧，不是確定有。水滴雲不一定低，上方有高雲時看不到，乾燥的沙地也可能變紅。這段說明在頁面的資訊鈕裡，圖上方不寫。缺 3.9 微米的資料時只畫灰階，這時圖上方會寫明無法標出。
- **核對（白天）**：2026-12-18 13:10 和 NOAA-21 衛星同一時刻的影像比較（0 到 255）：雲的中位數相差 1 以內，海面藍色多約 10，陸地亮約 15 到 20。
- **核對（夜間）**：和氣象署 2026-12-27 20:00 的東亞圖在共同範圍逐點比較（0 到 255）：差的中位數約 1，88% 的點相差 10 以內；兩張圖的紅色範圍各占 7%。只比對過這一張。
- **限制**：太陽低於約 12 度時逐漸不扣空氣的光，圖會偏藍。沒有修正霾和雲頂高度。
- **解析度**：臺灣白天的亮度約 0.5 公里、顏色約 1 公里，晚上都是 2 公里；東亞都是 4 公里。

### 雲圖的讀取和保存

NOAA 的檔案放在美國東岸。從東亞讀一張要 3 到 15 秒，八成以上在等網路，所以把工作分給幾個 Durable Object（`src/pictures.js`）：

- **就近讀取**：靠近 NOAA 的幾個負責下載和解壓，只把做好的圖（最多約 1 MB）送回來。東亞的真實色有 4 列檔案，每列一次請求，同時處理兩列，所以不會超過免費方案每次請求的 50 個檔案。檔案一邊下載一邊解壓，只留下每一格的總和，一次也只做一張圖，所以用的記憶體很少。
- **就近保存**：靠近訪客的一個保存最近 25 小時做好的圖，看過或預先讀好的都直接給。
- **預先讀好**：排程每分鐘看有沒有新的觀測，有就先做好三種圖，再從新到舊補齊最近一天缺的，每次最多 9 張。連續兩天沒有人看就停止，下次有人看時再開始。`wrangler.toml` 的 `CLOUD_AHEAD` 改成 `off` 就只在有人看時才讀。
- **白天的東亞真實色**：一張要下載約 140 MB，所以只在有人看過雲圖的一小時內預先讀，而且只補最近兩小時；其他時間有人選了才讀。

| 每個時間的下載量 | 白天 | 晚上 |
|---|---|---|
| 亮溫，兩個範圍一起 | 5 MB | 5 MB |
| 真實色，臺灣 | 約 17 MB | 1 MB |
| 真實色，東亞 | 約 140 MB | 11 MB |

- **用量**：預先讀取每天從 NOAA 下載約 3 GB，另外加上看雲圖期間的東亞真實色。Cloudflare 免費方案每天有 10 萬次請求和 13,000 GB-s 的執行時間，估計用到約 5,000 次和幾百 GB-s；保存的圖約 0.2 GB，上限是 5 GB。NOAA 的資料公開免費。

### 保護方式

資料 API 的網址是公開的，所以有三層保護：

1. **來源檢查**：只接受從本站頁面或 `ALLOWED_ORIGINS` 列出的網址發出的請求（看 `Origin`、`Sec-Fetch-Site`、`Referer`）。其他網站不能直接嵌用。`/api/winds` 例外，任何人都能讀，裡面只有氣象署公開的預報。
2. **次數限制**：每個 IP 每分鐘最多 60 次（`wrangler.toml` 的 `RATE_LIMIT_PER_MIN`），IPv6 以 /64 網段計算。
3. **快取**：整理好的結果快取 5 分鐘，含有測站觀測的最多 1 分鐘（和測站觀測一起到期，不會一層一層累加）；鄉鎮清單和日出日沒快取 1 小時；抓取失敗也會記住 20 秒（本站自己的錯誤 3 秒）。只有存在的縣市、鄉鎮和測站會被查詢，所以每個 Worker 執行個體打到氣象署的次數有上限。

有心人可以用程式偽造標頭，來源檢查只能擋掉一般的盜用，真正的上限靠次數限制和快取。

其他保護：

- 連接器每個請求最多 10 則訊息。
- 頁面的安全政策只允許頁面自己的程式執行。改過 `public/index.html` 的程式後要執行 `npm run csp`，否則測試不會過。
- 增減資料、裝置上存的內容、伺服器保留的內容或外部服務時，同時改 `public/index.html` 裡的資料來源和隱私政策。測試會核對資料代碼、裝置上存的項目和頁首載入的外部網址，其他的要自己核對。
- Cloudflare 只記錄錯誤，不記錄請求網址和訪客 IP（`wrangler.toml` 的 `invocation_logs = false`）。

想改用 Cloudflare 內建、跨機房的次數限制時，把 `wrangler.toml` 最下面 `[[ratelimits]]` 那幾行的 `#` 拿掉再推上來（先確認你的方案支援 Rate Limiting）。

### GitHub Pages

頁面發佈在 `https://mjay-atm.github.io/meteoron/`，資料一樣向 Worker 拿，授權碼仍然只在 Cloudflare。

- main 上的 commit 改到 `public/`、`scripts/build-pages.mjs`、`scripts/csp.mjs`、`.github/workflows/pages.yml`、`package.json` 或 `package-lock.json` 時，GitHub Actions 會先安裝測試套件並跑 `npm test`，通過才發佈；也可以在「Actions」頁手動執行。
- Worker 網址寫在 `.github/workflows/pages.yml` 的 `WORKER_URL`（只到網域，不含 `/mcp/` 那段）。
- Worker 只接受 `wrangler.toml` 的 `ALLOWED_ORIGINS` 列出的網址跨站呼叫，目前是 `https://mjay-atm.github.io`。
- 免費方案的 GitHub Pages 需要 repo 是公開的。repo 裡沒有任何授權碼或密碼。
- 第一次要在 repo 的「Settings」→「Pages」把「Source」選成「GitHub Actions」。

### 版本號與快取

GitHub Pages 會快取頁面約 10 分鐘，所以 `scripts/build-pages.mjs` 每次發佈都自動產生版本號（commit 前 8 碼＋發佈時間），寫進頁面的 `<meta name="app-version">` 和 `version.json`。

- 頁面打開、從背景切回、按 ↻ 時，會不經快取讀 `version.json`，版本不同就帶新的 `?v=` 重新載入，並保留選的縣市鄉鎮、畫面與分頁。
- 同一個新版本 10 分鐘內只自動重載一次，避免快取還沒全部更新時一直重載。
- 讀不到 `version.json` 時頁面照常運作。Worker 直接提供的頁面沒有版本號，不做這個檢查。

### 自訂網域

建議頁面和 Worker 用同一個自訂網域：

1. 網域要先在 Cloudflare 管理（Cloudflare 首頁「Add a domain」）。
2. Worker →「Settings」→「Domains & Routes」→「Add」→「Custom domain」，填例如 `weather.你的網域`。
3. 不用改程式。頁面和 API 在同一個網址，來源檢查會自動通過；連接器也可以改用新網域（workers.dev 網址繼續可用）。

如果改幫 GitHub Pages 設自訂網域，要把那個網址加進 `ALLOWED_ORIGINS`。

### 鄉鎮界線資料

各行政區地圖的界線來自內政部「鄉鎮市區界線（TWD97經緯度）」（政府資料開放平臺 dataset 7441，依政府資料開放授權條款第 1 版使用），取自 [taiwan-atlas](https://github.com/dkaoster/taiwan-atlas)（MIT 授權）轉好的 `towns-10t.json`，再用 `scripts/build-geo.mjs` 依縣市切開、簡化並轉成 SVG 路徑。檔案裡的 `p` 是經緯度換算成地圖座標的係數，用來把測站放到地圖上，也用來判斷你的位置落在哪個鄉鎮。界線經過簡化，緊鄰交界的位置可能判到隔壁。

東沙、南沙、釣魚臺等離縣市主體太遠的島嶼不畫；金門的烏坵、連江的東引放在右上角的小框；蘭嶼留在原位。

重新產生（需要 topojson-client、topojson-simplify、polylabel@1）：

```sh
node scripts/build-geo.mjs node_modules/taiwan-atlas/towns-10t.json public/geo
```

之後執行 `npm test`；如果縣市範圍變了，測試會列出頁面裡 `GEO_BOX` 的新內容。

衛星雲圖的海岸線來自 [Natural Earth](https://www.naturalearthdata.com/)（公眾領域），取自 [world-atlas](https://github.com/topojson/world-atlas)（ISC 授權）的 `land-10m.json`，切出範圍並簡化。臺灣的放大圖改用上面的縣市界線。重新產生：

```sh
node scripts/build-coast.mjs node_modules/world-atlas/land-10m.json
```

### 開發與測試

```sh
npm ci                   # 安裝鎖定版本的測試和部署工具（jsdom、wrangler），頁面和 Worker 本身不需要
npm test                 # 用模擬的氣象署資料測試 API、觀測存檔、預報雨量、連接器、Pages 產生器和頁面
npm run csp              # 改過頁面程式後，更新 public/_headers 的安全政策
npx wrangler dev         # 先跑測試再於本機執行；需要 .dev.vars 裡放 CWA_API_KEY（.dev.vars 不會進 git）
```

資料來源：中央氣象署開放資料平臺（F-D0047-091、F-D0047 鄉鎮三天與一週預報、F-C0032-001、F-C0035-015/-017/-023/-024、F-C0041-001 到 -008、F-B0046-001、O-B0045-001、M-A0064、M-A0060、O-A0059-001、O-A0043-004、O-A0001-001、O-A0002-001、O-A0003-001、C-B0024-001、W-C0033-001 到 -006、A-B0062-001）。衛星雲圖另取自 NOAA 公開的向日葵九號資料（AHI-L2-FLDK-ISatSS，衛星屬於日本氣象廳），真實色全部來自那裡。約 500 個自動站每 10 分鐘的陣風取自中央氣象署 QPEplus 網站。

---

## English

A weather page built on the Central Weather Administration (CWA) open data, served from the same Cloudflare Worker as Claude's CWA-MCP connector.

- A one-line notice stands at the top of every page: 「資訊請以中央氣象署為準，本平台僅供參考」 (the CWA's information prevails; this site is for reference only). It is part of the page itself, so it shows while data loads or when loading fails, and it scrolls away with the content.
- Every page ends with three links. 資料來源 (data sources, `/sources`) lists each dataset with its use and licence; 隱私政策 (privacy policy, `/privacy`) says how the position is used, what is sent and kept, what is stored on the device, which services the browser connects to and how to get in touch; 問題回報 (report a problem) opens this repo's [issues](https://github.com/mjay-atm/meteoron/issues) in a new tab, where writing takes a GitHub account. The button at the top left of the first two leads back to the page they were opened from.
- Every section is a pane of translucent glass over a dark blue gradient that stays still behind it; maps and warnings have an opaque ground, so that their colours do not change. The figure to notice first in each list stands on a white label: the strongest wind (from level 6), the most rain (from 10 mm) and the highest chance of rain (from 50%), with all that tie; so does the strongest radar echo from 40 dBZ. Below that nothing is labelled. On a device set to reduce transparency or to increase contrast, every ground is opaque.
- On open, the page asks for your location: forecasts are for the county and township you are in (by the township boundaries), current conditions come from the station nearest to you (among those reporting a temperature; it can be in a neighbouring township or county). For a place picked from the menus or a map, current conditions come from the station nearest to its forecast point; a place you pick before your position is known stays. Your pick is remembered on this device; your position is only compared in the browser and never sent.
- The buttons at the top of the entry, forecast and observation pages name the place shown and how it was picked: for a pick by hand the county and the township are filled, for your position 定位 (locate) is. Neither is while the page still looks for your position on opening, or on a first visit before any pick. The filling changes together with the place on the page, and not at all when a change of place fails.
- Picking a county shows all of it first (全縣 or 全市); the second menu or the map then picks a township. So do the county tiles at the bottom of the observation page. When you change the place or the station, or refresh, what is on the page stays until the new data are all in and then changes in one step. If that takes more than 1.5 seconds, the new place's name comes first, and figures that are not here yet are empty frames instead of those of the place before. When a township's forecast cannot be loaded, the page stays where it was and says why.
- While data are on their way, what does not depend on them is drawn already: names, frames, scales, keys, dates and the base maps. Dates and periods are those of CWA's newest forecast, and are left out around the time a new one is due. No figure stands there yet, and the buttons 展開 (expand) cannot be pressed. When it takes more than about 0.4 seconds, a small version of the site's own mark (with a shorter tail and closer to level) is written over and over in one stroke and wiped again, to show that something is loading: on the blocks that are not here yet, and on the entry page beside the titles 預報 (forecast) and 觀測 (observation), each until its own data are in. When both are and the page still looks for your position, it stands below the buttons at the top instead. It takes no room, stands still on a device set to reduce motion, and screen readers hear what is being loaded. Failures and missing data are still told in words.
- The entry page lists the county's warnings: typhoon, heavy rain, strong wind on land, dense fog, low temperature and high temperature. Each shows only its title (name, lamp colour, end time); the info button on the right, or the title itself, opens CWA's original text, and a second press closes it. Heavy rain, strong wind, low and high temperature have a lamp colour per township: the title gives the chosen township's, with the dot in the same colour. A warning that does not cover the chosen township is not shown; without a township, all of the county's are. Nor is one past its end time. The opened part also lists the county's townships by lamp colour. A white dot means that there is no township data, and the warning then shows for the whole county: typhoon, dense fog, or CWA's township data is not from the same issue as the warning.
- The forecast card on the entry page has eight cells with the forecast of the chosen township (of the county when none is chosen): 今早 (today), 今晚 (tonight), 明早 (tomorrow) and 明晚 (tomorrow night) above, the four days from the day after tomorrow below. 早 is 06:00 to 18:00, 晚 18:00 to 06:00, and a day 06:00 to 06:00. At the left of a cell stand its name, the weather icon and the chance of rain, at the right the highest temperature, the capsule and the lowest; all eight share one scale, in the colours of the research page. A day has the icon of its daytime and the higher chance of rain of day and night, "-" where CWA gives none. After noon 今早 reads 下午 (afternoon). Once today's daytime is over the later days move up, and past midnight the rest of last night is left out.
- The observation card on the entry page draws the station's readings as four small pictures. Humidity is a ring. Wind is a compass whose arrow points where the wind blows to, sized and coloured by Beaufort level as on the other pages. Today's rain is a drop that is fuller and of a deeper blue with each class of CWA's rain map. Pressure is the curve of the last 24 hours, on a scale of at least 8 hPa. It is the pressure at the station's own height, not reduced to sea level, so mountain stations read much lower. Automatic stations that report every 10 minutes give their pressure on the hour only, so the same station's last one (at most 2 hours old) is shown with its time, also among the readings on the observation and forecast pages. Without one there is a "-", and hours missing from the curve stay empty.
- The current conditions on the forecast page and those of the chosen station on the observation page share one set of pictures, always 11 readings. To the right of the temperature stand the highest and lowest of the day with their times. The nine below are humidity, rain and pressure (drawn as on the entry card), a compass each for the wind now, the highest 10-minute average wind and the strongest gust, and the UV index, visibility and sunshine. The UV index is an arc in the colours of CWA's five classes (from 0, 3, 6, 8 and 11). Visibility is four ridges one behind the other; one more shows from 3, 11 and 21 km. Sunshine is a sun with one ray for each hour. What a station does not have is a "-" without a picture, while a reading of 0 is drawn. Folded up, the block on the forecast page keeps the weather, the temperature and the highest and lowest of the day.
- The forecast page's township map switches between weather, temperature, rain chance, rain amount, rain in the next hour and wind. Wind arrows point where the wind blows to, the number is the speed in m/s, and the colour has six steps by Beaufort number; CWA's week forecast goes no higher than ≥11 m/s (Beaufort ≥6). Eleven districts in western 新北市 are too small for labels on the county map, so they show only their colours inside a blue outline; tap it for an enlarged map with each district's name and value.
- The 3-hourly chart shows temperature, rain chance and wind. The wind is the average wind, not gusts, and the key starts with 平均風 (average wind) to say so. Each slot has an arrow that points where the wind blows to, sized and coloured by Beaufort level: hollow up to 5; larger and yellow for 6 and 7; largest and red from 8, darker with each level, with one colour from 12 up. CWA's 3-day forecast also goes no higher than ≥6, drawn in the yellow of level 6, so the colours from 7 up do not appear at present.
- "Forecast rain" (預報雨量) lists the township's total rain in mm for each period: the next hour, 12-hour periods over the next 48 hours and, during land typhoon warnings, 6-hour periods too. The large figure is the largest amount within the township, with its average below; without a township it is the county's wettest one. On the map, rain has the colours and classes of CWA's quantitative precipitation forecast map, drawn in either of two ways: "largest per township" (各區最大雨量), one value each, or "distribution" (雨量分布), CWA's rain areas redrawn as colours under the township borders, fainter outside the county. Below 0.5 mm is white as on CWA's map, on land only; places without data are dark grey. "Rain in the next hour" (未來 1 小時雨量) in the map's menu goes straight to the hour extrapolated from radar; when that hour is over or cannot be read, the map says so and does not switch to another period. See [How forecast rain is worked out](#how-forecast-rain-is-worked-out).
- The observation page puts every station of the county on a township map; tap one for its readings and history (temperature, humidity, wind, rain, pressure, sunshine, UV; 24 hours to 30 days). Wind has both the average wind and gusts: within 24 hours some 500 automatic stations have a gust every 10 minutes and the others the highest gust of each hour; from 3 days on, all charts show the highest of each hour. The chart says which it is, and hours without a gust stay empty. The average wind is hourly, so 10-minute gusts run on to a later time than it does.
- A station's weather is described in CWA's own words, except that for automatic stations reporting every 10 minutes the newer rain reading tells first whether it is raining, see [Inferred station weather](#inferred-station-weather). An inferred description has an info button beside it that says what it is based on, with the times; on the entry page this stands behind the info button at the top.
- The research page (its address ends in `/lab`) compares the coming week of any townships, from any county. Wind, rain and temperature each have a set of charts with one row per township, all on the same scale. Every day is equally wide, from 06:00 to 06:00 with the night as its second half, so a day stands in the same place in all three sets; hours that are over are left empty. After midnight the charts begin with 凌晨 (the rest of the night, to 06:00), half as wide as a day, which shares its date with today; it is gone once CWA updates the forecast at about 05:00. Below the heading of each set is a row of weekdays and dates, with the unit on its left, which stays at the top of the screen while you scroll. Tap or slide on a chart to have that period's figures written on every row. The top of the screen names what is marked, in the terms of the set in the middle of the screen, or of the one you just tapped: for wind and rain 白天 (day) or 晚上 (night), and ‹ › move by half a day; for temperature 整天 (the whole day), and they move by a day. A day with only one half left in the forecast is named after that half. While a township is in the area of a strong wind warning (陸上強風特報), a bar above its wind arrows covers the hours of the warning, with its lamp written in it: 黃燈 (yellow), 橙燈 (orange) or 紅燈 (red). Tap a period of the warning to read what the lamp means, such as average wind of level 9 or gusts of level 11 and up for orange. The township forecast never writes more than ≥6, so the lamp tells where the wind may be stronger; it is the highest lamp for the whole time, not a forecast for each period. The bar goes when the warning ends, and a line below the heading says so when the warnings or the lamps of the townships cannot be read. Temperature is a capsule per day, from the day's lowest to its highest, with one line joining the highest and one the lowest, and a faint fill in the same colours between them. Only the week's highest and lowest are written (on the earliest day if several are equal) until you tap a day, which then shows its own; the night counts with the day before it, until 06:00. Three buttons beside the rain heading choose what it shows: 未來1小時 (the next hour) is one bar per township, full for the largest amount in your list and in proportion for the others; 未來一週 (the coming week) is the amount in every 12 hours, and what the page opens on; 機率 is the chance of rain. The colour of 未來1小時 goes by the class of the amount; the bars of the other two are one blue, lighter the higher they are, and the height of an amount goes by class and is not proportional. The week's amounts come from the quantitative precipitation forecast maps, then the 3 km regional model, then the global model, and the names above the bars say which one each stretch is from. An amount covers 08:00 to 20:00 or 20:00 to 08:00, 2 hours later than wind, temperature and chance, and stands in the day or the night of its date all the same. Periods without a CWA forecast are hatched, never shown as 0. The keys to the charts, the time resolution of each product, the start times of the model runs and the data sources open from info buttons. The list of townships folds up once you have picked them, and your picks are remembered on this device.
- The research page opens with the radar echoes (雷達回波), which CWA updates every 10 minutes. The map starts on all of Taiwan, with a pin where you are once your position is known; 所在地 switches to the 40×40 km around you, and a menu to any township you picked (all of it with some surroundings, at least 20×20 km). When 所在地 is pressed without a position, or there is no radar data near you, it shows all of Taiwan and says why. Each cell is about 1.3 km, drawn as it is in the grid and not interpolated. The colours and steps are those of CWA's radar map, and nothing below 0 dBZ is coloured; the largest value in the area stands above the map and reads 0 dBZ without an echo. Places without data are grey, and an area without any data is named as such, so neither is taken for a place without an echo. The page loads the whole grid once and picks the area on the device, so switching is instant and your position is never sent.
- ‹ › on the radar echoes move 10 minutes at a time, up to 24 hours back, and keep the area; ↻ returns to the latest. Past echoes are read from CWA's history API only when asked for, and the Worker keeps those it has read for a day. The time shown is always the observation time of the picture: while another one loads, the last picture and its time stay, and a time without a file at CWA is shown as having no data, never filled with another one.
- Below the radar echoes is the cloud picture (衛星雲圖), drawn from the data of the Himawari-9 satellite; it opens on all of Taiwan in true colour. Buttons choose one of three looks. 真實色 (true colour) is made of blue, green and red light by day, close to what an eye would see; at night it is infrared, with possible low cloud or fog in red, see [True colour cloud picture](#true-colour-cloud-picture). 色調強化 (enhanced) and 紅外光 (infrared) show the **brightness temperatures** of channel 13 (10.4 µm), those of the cloud tops, or of the ground or sea where there is no cloud. They are **not air temperatures**, and the scale says so. The colours of 色調強化 were read off CWA's enhanced cloud picture with the temperatures of the same scan, and its steps may be off by about 0.5 °C; 紅外光 is grey, with colours from -20 °C down. Only a tap changes the look; it never switches by itself. Buttons also switch between three areas: 全臺 (all of Taiwan, about 540×540 km), 所在地, the 40×40 km around you, and 東亞 (East Asia, about 3300×3300 km). A menu switches to any township you picked. Every area but East Asia is exactly that of the radar echoes, with Taiwan at the same place and size in both pictures, so the two can be compared. Without a position it shows all of Taiwan, and away from Taiwan East Asia, and says why. A picture comes every 10 minutes (the satellite skips 10:40 and 22:40 every day), from NOAA, or from CWA while NOAA is late; the source of the picture shown stands below its time, see [Sources of the cloud picture](#sources-of-the-cloud-picture). The observation time, its age and the lowest brightness temperature in the area stand above the map, and a latest picture older than 75 minutes is called old. ‹ › work as on the radar echoes: 10 minutes at a time, up to 24 hours back, with ↻ for the latest. Each map has its own time; set both to the same one to compare them. A time without a scan, or with an incomplete one, is shown as having no picture, never filled with another one. The satellite's points are drawn as they are and not interpolated: near Taiwan each is about 2 km wide, so they show as blocks up close; East Asia has every second point. In true colour the points are about 0.5 km wide near Taiwan by day, 2 km at night, and always 4 km in East Asia. The satellite sees Taiwan at a slant from the south-east, so high clouds appear too far north-west, by about 7 km for a top at 10 km. Places without data are hatched. Once the section is less than a screen below the view, it loads the files for Taiwan, some 50 KB for the brightness temperatures and 0.7 MB for true colour; those for East Asia only once it is chosen, some 250 KB and 0.6 MB; all of Taiwan, the area around you and those of townships are cut out of the Taiwan file on the device, so your position is never sent.
- Every visit fetches fresh CWA data: county week and 36-hour forecasts, township 3-hourly and week forecasts, forecast rain, the nearest station's observations, weather warnings, and sunrise/sunset. Below the buttons at the top, the entry page has a line of times: one date leads it, and a time on another day has its own. The time after 更新於 (updated at) is that of the part loaded first; when it is more than 5 minutes old, picking a place or locating loads everything anew.
- The page can be put on a phone's home screen, where it opens without an address bar. On the first visit the entry page explains how, below the warnings: on Android an install button opens the browser's install window, or lists the steps in its menu while the browser does not offer one (Chrome does after a tap and 30 seconds on the page); on iPhone and iPad only the browser's share menu can do it, so the steps are listed; inside LINE it first leads to the phone's browser. Once closed it does not come back by itself, but it can be opened from the info button at the top right.
- Without a connection the page still opens and shows the forecast that this device loaded last, with the time of loading. The counties and townships seen are kept for up to 7 days, and periods that are over are not shown. **Warnings and observations are not kept**, so that old ones do not pass for current ones; everything is loaded anew once there is a connection. The page itself is always asked for on the network first, so it does not stay on an old version. On an iPhone, metéōron on the home screen and Safari store their data apart, so after installing it has to be opened once with a connection before it works without one.
- The CWA key lives only in a Cloudflare secret: never in this repo, the page, or any response.

### URLs

| URL | Content |
|---|---|
| `https://mjay-atm.github.io/meteoron/` | Weather page (GitHub Pages) |
| `https://cwa-mcp.<your-subdomain>.workers.dev/` | Same page, served by the Worker |
| `…/lab` | Research page, after either address above |
| `…/sources`, `…/privacy` | Data sources and privacy policy, likewise |
| `…/gust-log` | Log of the requests for 10-minute gusts, likewise; no page links to it |
| `/api/overview` | Nationwide county forecasts, observations and warnings (for the page) |
| `/api/town?county=桃園市&town=桃園區` | Township 3-hourly forecast, nearby stations, sunrise/sunset (for the page) |
| `/api/towns?county=桃園市` | 12-hourly week forecast for every township in a county (for the map) |
| `/api/rain?county=桃園市` | Forecast rain of every township in a county for each period (for the page); `&map=1` adds the outlines of the distribution, `&week=1` a week of amounts from the numerical models |
| `/api/radar` | The whole grid of the latest radar echoes, packed as text, see `src/echo.js`; with `time=2026-12-26T21:50:00%2B08:00` the echoes of a time in the last day, where `v` is `null` when CWA has no file for that time (for the research page) |
| `/api/clouds?area=asia` | Brightness temperatures of the latest infrared cloud picture, with `area` either `asia` or `taiwan`: a line of JSON (time, source, area, lowest value), then a byte per point, see `src/clouds.js`; with `&time=2026-12-27T05:20:00%2B08:00` that of a time in the last day, only the line when there is none (for the research page) |
| `/api/clouds?area=taiwan&look=colour&time=…` | The true colour cloud picture of that time, which must be given: a line of JSON, then the brightness of each point and two colour differences, see `src/truecolour.js`; only the line when there is none; `marks` is `false` when low cloud at night could not be marked (for the research page) |
| `/api/stations?county=桃園市` | Current observations of every station in a county (for the station map) |
| `/api/points` | IDs and positions of all stations reporting a temperature (the page finds the nearest one on the device) |
| `/api/history?station=467050` | One station's hourly observations for the last 31 days; `gs`, `gd`, `ga` are the highest gust of the hour before, its direction and how many minutes earlier it blew; `g10` has the 10-minute gusts of about the last day, `null` for a station without them (for the page) |
| `/api/pressure?county=桃園市` | Hourly pressure of the last 24 hours at every station in a county, one value per hour since `from`, `null` where none is saved (for the entry page) |
| `/api/gust-log` | Log of the requests for 10-minute gusts, see `src/gust-log.js` (for `/gust-log`) |
| `/api/winds` | List of the wind forecasts kept; with `?towns=<id>&kind=3h` (or `12h`) one township forecast, with `?model=<id>` one run of the model, see `src/winds.js` (for no page; can be opened by its address) |
| `/mcp/<MCP_SECRET>` | Claude connector |

Connector tools: `township_forecast`, `county_forecast_36h`, `current_observation`, `weather_warnings`, `cwa_raw_query` (any dataset ID).

### Files

```
public/index.html   Weather page (HTML, CSS and JavaScript in one file)
public/_headers     Security headers for the page
public/geo/         Township boundaries per county (one small file each, for the maps and locating) and the coastlines of the cloud picture (coast.json)
public/icons/       Icons; icon.svg is the original, the PNG files are made from it
public/manifest.webmanifest  Name, icons and colours on the home screen
public/sw.js        Opens the page without a connection (service worker)
public/gust-log.html, .js  Page with the log of the requests for gusts
src/index.js        Worker entry: routes to the page, data API and connector
src/api.js          Data API for the page (origin check, rate limit, cache)
src/archive.js      Archive of hourly observations and 10-minute gusts (Durable Object)
src/gusts.js        Reads QPEplus's files of 10-minute gusts
src/gust-log.js     Turns the log of the requests to QPEplus into what /gust-log shows
src/rain.js         Reads the rain maps and grids and works out each township's forecast rain; also keeps the radar echoes (Durable Object)
src/pictures.js     Reads, keeps and reads ahead the satellite's cloud pictures (the same kind of Durable Object)
src/echo.js         Reads the radar echo grid and packs it as text
src/clouds.js       Reads the brightness temperatures in the satellite files of NOAA (HDF5) and CWA (HDF4) and cuts out the areas for the page
src/truecolour.js   Reads the visible and infrared light in NOAA's satellite files and works out the true colour cloud picture
src/shared.js       What rain.js and pictures.js share
src/model.js        Reads rain and wind from the numerical models' files (GRIB2)
src/winds.js        Keeps the winds that CWA forecasts, to compare them with the observations (Durable Object)
src/rain-points.js  Sample points of every township, built by scripts/build-rain-points.mjs
src/contours.js     Turns a grid into outlines per rain class (for the distribution)
src/mcp.js          Claude connector (MCP)
src/cwa.js          CWA API client and parsing (shared)
test/               Tests with mocked data (npm test)
scripts/build-pages.mjs        Builds the GitHub Pages site with /lab, /sources, /privacy and /gust-log (adds the Worker URL, version and security policy)
scripts/csp.mjs                Hashes the page script and updates public/_headers (npm run csp)
scripts/build-geo.mjs          Builds public/geo/ (rerun only when boundary data changes)
scripts/build-coast.mjs        Builds public/geo/coast.json (rerun only when the cloud picture's areas change)
scripts/build-rain-points.mjs  Builds src/rain-points.js (rerun only when boundary data or the rain map's layout changes)
.github/workflows/pages.yml    GitHub Pages publishing
.github/workflows/test.yml     Tests and a trial Worker build on every push and PR (no deploy)
wrangler.toml       Cloudflare deploy config
```

### First-time setup: auto-deploy from GitHub to Cloudflare (works on an iPhone)

Cloudflare's UI changes now and then, so button names may differ slightly. Use Safari; turn the phone sideways if the screen is cramped.

1. Sign in at https://dash.cloudflare.com, open "Workers & Pages" (possibly under "Compute") and select the existing Worker **cwa-mcp**.
2. Go to "Settings", find "Build" and press "Connect" next to "Git repository".
3. Choose "GitHub". The first time, GitHub asks you to install Cloudflare's GitHub App:
   - Choose your own account.
   - Under "Repository access", choose "Only select repositories" and tick only **meteoron**.
   - Press "Install & Authorize". This lets Cloudflare read the repo, so check the screen before pressing.
4. Back in Cloudflare, set Repository to **meteoron** and Branch to **main**.
5. Keep the defaults for the other fields:
   - Build command: empty (`wrangler.toml` runs `npm test` before each deploy)
   - Deploy command: `npx wrangler deploy`
   - Root directory: `/`
6. Press "Connect" (or "Save").

On every commit pushed to main, Cloudflare runs the tests and deploys only if they pass; otherwise the previous version stays up. The Worker's "Deployments" or "Builds" page shows which commit each deploy came from.

Deploys leave secrets alone, so `CWA_API_KEY` and `MCP_SECRET` are kept and the connector URL does not change. Always change code in the repo, not in Cloudflare's web editor, or the next deploy will overwrite it.

Only the current deployment is served; individual versions have no URL of their own (`preview_urls = false` in `wrangler.toml`).

> `name = "cwa-mcp"` in `wrangler.toml` must match the Worker's name in Cloudflare, or the deploy fails.

#### Checking a deploy

- Cloudflare: the top entry on the Worker's "Deployments" (or "Builds") page should be the latest commit, marked successful.
- GitHub: the commit shows Cloudflare's check mark (a red cross means it failed; open it for the log).
- The Worker URL should show the weather page; ask Claude a weather question to check the connector.

### Hourly observation archive

CWA's open data has 30 days of hourly history for staffed stations only and just short-term past files for the others, so the Worker keeps its own:

- **Schedule**: every 5 minutes from minute 5 to 40 of each hour, it asks CWA for the reading each station took on the hour (temperature, humidity, wind, gust, pressure, rain, UV, sunshine). Once most stations have moved past the hour, it stops asking for that hour.
- **Past files**: once an hour it also takes the hourly file of all stations (O-A0001-001) from CWA's [short-term history API](https://opendata.cwa.gov.tw/dist/opendata-history-swagger.html), only to fill in temperature, humidity, wind, gust, pressure and rain missing from the archive, such as hours before it started or missed by the schedule. The files have no sunshine or UV. CWA's documentation does not say how long it keeps them, so the last 24 hours come first and any older file it lists follows at one an hour.
- **Staffed stations**: the past 30 days are also copied from C-B0024-001. CWA publishes these a day or two later, and the published values then take precedence; its wind directions have only 16 points, so directions already saved in degrees are kept. It has no gusts.
- **Hourly gusts**: a gust in the open data is the highest of the last full hour, also in the 10-minute dataset, which renews it once an hour. So the reading taken on the hour has that of the hour before. One that blew outside that hour, or has no time, is not saved.
- **10-minute gusts**: for some 500 automatic stations they come from the station layer of CWA's [QPEplus](https://qpeplus.cwa.gov.tw/pub) site, one file per 10 minutes. Compared at 2026-12-29 19:00, the highest of the six equalled the hourly gust of the open data at all 78 stations that had both. They also fill in the hourly highest gust; when a station lacks some of the six, the others are used.
- **Requests to QPEplus**: the site advises against automated fetching, so as a rule one file is read per 10 minutes, with 5 minutes between two requests at least, and never because of a visitor. Its answers do not tell when a file was written, so the archive finds out step by step: it asks 30 minutes after the reading at first, and 1 minute sooner after each file that was there. When one is not there for the first time it goes back 1 minute and stays; only after 144 files (about a day) does it try 1 minute sooner again. One late file now and then does not change the time: a file that is not there when it is first asked for takes 36 off that count, and only when fewer are on it does the archive go back 1 minute. A file read too early may be unfinished: when more than 3 % of the usual stations are missing, or when the archive has just settled on a new time, the file is read again once it is 30 minutes old, which fills in the rest; if that brings more than 1 % of the stations, it goes back 1 minute. A file that cannot be read does not hold up the next one: it is asked for once more 5 minutes later, then the next file has its turn as usual, and the missing one is asked for between the later ones, after 10, 20 and 40 minutes and then once an hour, and given up after 3 hours. Only after 4 failures in a row (usually 3 files) does the archive pause: the wait doubles, from 10 minutes up to 6 hours, and no file is asked for early until one is read again. When refused (HTTP 401, 403, 429, 451) it stops for a day and then starts from 30 minutes again. Files from before the start are not filled in. With `QPEPLUS_GUSTS` in `wrangler.toml` set to `off`, that site is not asked at all and the page uses the hourly gusts.
- **Log of the requests**: each request to QPEplus is written down with its time, file, result, number of stations and wait, and kept for 31 days; `/gust-log` shows it. It lists how each missing file was dealt with and whether the next one was asked for on time, and refusals, pauses, files with few stations and unusual intervals. It holds nothing about visitors, and the gusts go on when it cannot be written.
- **Missing values**: every reading is the station's own. Where there is none, the hour stays empty: nothing is estimated or taken from another station.
- **Hourly rain**: the station's own past-hour rainfall. Stations without it use the rise of their own total for the day, left empty when the previous hour is missing.

The data is in the SQLite storage of one Durable Object and is kept for 400 days, the 10-minute gusts for 31. The binding, its creation and the schedule are in `wrangler.toml` and take effect on deploy, with nothing to set up in Cloudflare. With about 900 stations it writes some 55,000 rows a day, within the free plan's 100,000; the 10-minute gusts of all stations share a row, so they take only some 150 a day, and the log of the requests a few hundred.

### Archive of wind forecasts

To find out which forecast comes closest to the measured wind, above all at Beaufort 3, 4 and 5, past forecasts have to be compared with observations. CWA replaces its files with every issue, so the Worker keeps them first. The page does not show them yet:

- **Township forecast**: wind speed, Beaufort level and direction of all 368 townships in CWA's own words, from the 3-day forecast (every 3 hours) and the week forecast (every 12 hours). They are read from F-D0047-093, one archive for all of Taiwan of about 5 MB, once per issue; while there is no new one, CWA is only asked whether there is.
- **3 km regional model** (M-A0064): wind 10 m above the ground, a run every 6 hours with a field every 6 hours from hour 6 to 84. The whole grid around Taiwan is kept, so that the cell nearest to a station can be taken later as well as the strongest one in a township. A run takes about 42 MB to read and 0.6 MB to keep.
- **ECMWF's forecasts are not kept**: its open data archive still has every past run, which can be read when comparing.
- **Schedule**: the cron trigger of the observation archive, after its other jobs; no visitor causes a request. Each run of the trigger reads 4 of the model's files, which takes little memory. A failure is only noted and does not affect anything else.

The data is in a third Durable Object and kept for 35 days, about 80 MB; older data is deleted automatically. The average winds and gusts that were measured are in the [hourly observation archive](#hourly-observation-archive), which keeps them for longer. With `KEEP_WINDS` in `wrangler.toml` set to `off` nothing more is read, and what is kept is deleted once it is too old.

### Inferred station weather

CWA publishes its weather descriptions about 5 minutes after the rain readings, so when rain has just started or stopped, the description is still that of 10 minutes before. In CWA's files of 2026-12-29, 19:00 to 19:30, the description of the 322 automatic stations that report every 10 minutes holds 有雨 (rain) exactly when the station measured rain in the 10 minutes before, without exception; the previous description with the new rain reading also told every time whether the next one would hold 有雨. So:

- **The sky** (晴 clear, 多雲 cloudy, 陰 overcast) stays that of CWA's latest description.
- **Rain** follows the same station's newer 10-minute reading (O-A0002-001): above 0 the description gets 有雨 (in place of 有靄, 有霧 or 有霾: mist, fog or haze), at 0 it loses it. No other station is used, and no radar.
- Once CWA's description of the same time is in, it is shown as written.
- Only the description and its icon change; the other readings keep their own observation time.
- **Nothing is inferred** for staffed stations (IDs starting with 46, which do not always follow the rule) and stations reporting every hour; when the description holds something that a rain reading cannot tell, such as thunder or snow; when the rain reading is missing; or when it is not newer than the description, more than 30 minutes newer, or itself 30 minutes old.

Most gauges count in steps of 0.5 mm, so in very light rain neither CWA's description nor this one may say 有雨.

### How forecast rain is worked out

| Period | CWA data | Notes |
|---|---|---|
| Next 48 hours, 12 hours each | F-C0035-015, -017, -023, -024 | Quantitative precipitation forecast maps. They come as pictures only, so the classes are read back from the colours and the result is a range, such as 10–15 mm |
| Next hour | F-B0046-001 | Radar extrapolation on a grid of about 1.3 km, updated every 10 minutes |
| Next 48 hours, 6 hours each | F-C0041-001 to -008 | A grid of about 5 km, issued only during land typhoon warnings |

From a grid to one value per township:

1. Every township is covered with points about 300 m apart, which are the pixels of the rain map (`src/rain-points.js`).
2. Each point takes its class on the rain map; for a grid, its value is interpolated between the four grid points around it.
3. The largest amount is the largest of these points, and the average is their average.

So a township smaller than a grid cell still gets a value, and one that a cell only touches does not simply take that cell's rain.

The distribution uses the same data, not CWA's picture. On a rain map every pixel has its class, and a pixel under a border line takes the commonest class beside it; a grid is interpolated as in step 2. Each class is then traced as an outline, which the page fills with its colour. Outlines from the rain maps are rounded slightly to remove the steps between pixels, so an edge can be off by about half a pixel (150 m).

- **Accuracy**: a grid value stands for a whole cell, so local rain can be heavier. On the rain map a class counts only with at least 3 points (about 0.25 km²), so a stray pixel cannot set the largest amount.
- **Reading the maps**: the colour bar, the position of the borders and the times written on each map are checked first. If any of them does not fit, the map is not used and nothing is guessed. CWA does not forecast amounts below 0.5 mm; places without a colour show `<0.5`.
- **No data**: shown as "—". F-B0046-001 has the same code for "no rain" and "no data", so the past hour's rain on the same grid (O-B0045-001) tells them apart. Wuqiu (烏坵鄉) is not on the rain maps.
- **Running**: CWA is asked whether the files have changed only when someone opens the forecast page, at most every 2 minutes, and no key is needed. The results are kept in a second Durable Object; its binding and creation are in `wrangler.toml` and take effect on deploy.
- **Memory**: the rain and the radar echoes share this Durable Object (the cloud pictures have their own, see [Reading and keeping the cloud pictures](#reading-and-keeping-the-cloud-pictures)). Unpacking one file takes 10 to 30 MB, and Cloudflare allows 128 MB. Going over that restarts the object, and every waiting request fails. So large files are read in turn, one at a time; the models' files are small and are read two at a time. A test asks for everything at once in Cloudflare's own runtime and checks the memory.
- **When it breaks off**: the Worker waits 1 to 2 seconds and asks the Durable Object once more, and reports an error only if that fails too. The page asks again when another place or page is chosen, or with ↻.

For the week on the research page, two of CWA's numerical models are added, each run every 6 hours:

| Model | CWA data | Notes |
|---|---|---|
| Regional | M-A0064 | A 3 km grid to 84 hours, of which about three days can be used |
| Global | M-A0060 | A grid of 0.25 degrees (about 25 km), used to 192 hours, after the regional model |

- **Order**: each 12-hour period (08 to 20 and 20 to 08 o'clock) takes the first source that has it: the quantitative precipitation forecast maps, the regional model, the global model. The next hour (F-B0046-001) is written as a number of its own, as one hour cannot be compared with 12. The 6-hour grid of typhoon warnings is not used here, since the 12-hour maps cover the same time.
- **Working out**: the files hold the rain since the start of the run, so the difference between two of them is the rain of a period, which then becomes one value per township as above. Each file has 60 or 180 MB, so only the 1.5 to 2 MB around the rain are read.
- **Meaning**: this is a model's result, not CWA's township forecast. A cell of the global model is often larger than a township, so neighbours come out much alike.
- **Running**: the schedule that saves the observations also looks for a new run and reads it ahead of time. A file whose format or grid is not as expected is not used, and the next source fills in.

If CWA changes the layout of the rain maps, the 12-hour amounts stop updating and Cloudflare's log says which check failed. Then update `ZONES` in `scripts/build-rain-points.mjs` and the check values in `src/rain.js`, and rebuild the points (no extra packages needed):

```sh
node scripts/build-rain-points.mjs node_modules/taiwan-atlas/towns-10t.json
```

### Sources of the cloud picture

Both sources hold the same scan by Himawari-9, in public files that need no key:

| Source | Data | Published after the observation |
|---|---|---|
| NOAA | AHI-L2-FLDK-ISatSS, [open data on AWS](https://registry.opendata.aws/noaa-himawari/). The full disk is cut into 88 tiles; the 16 that hold East Asia and Taiwan are read, about 5 MB | about 15 minutes |
| CWA | O-A0043-004, of which only the brightness temperatures are read, about 5.7 MB | about 50 minutes, sometimes held up for hours |

- **Order**: `CLOUD_FIRST` in `wrangler.toml` says which one is used first (`noaa` or `cwa`). The other one is asked only while the newest picture of the first is more than 40 minutes (NOAA) or 75 minutes (CWA) old.
- **The time never goes back**: only a picture observed later replaces the last one, so a change of source does not jump to an earlier time. When neither has a newer one, the last picture stays with its time, and the page calls it old.
- **Incomplete scans**: while some of NOAA's 16 tiles are missing, or when the satellite did not scan (10:40 and 22:40 Taiwan time every day), the last whole scan is used as the latest; nothing is patched together.
- **Checked**: for the scan of 2026-12-27 03:20 the places in both sources are the same all over the East Asia area, and the brightness temperatures differ by at most 0.08 °C.
- **Running**: see [Reading and keeping the cloud pictures](#reading-and-keeping-the-cloud-pictures). A file that is not as expected is not used.
- **Credit**: the satellite is that of the Japan Meteorological Agency (JMA); NOAA and JMA ask to be named as the source. The picture on the page has the brightness temperatures in whole degrees and in colour, so it is not the original data, and neither NOAA nor JMA endorses this site.

### True colour cloud picture

- **Data**: bands 1 (blue), 2 (green), 3 (red) and 4 (near infrared) in the same folder of NOAA's, and at night 13 (10.4 µm) and 7 (3.9 µm), all published at the same time as the brightness temperatures. CWA does not publish the blue and green bands, so there is no second source. While the latest scan has no true colour picture yet, or it cannot be read, the page shows the one before, up to an hour back, with its own time; when there is none at all it says so.
- **Colours**: the light is divided by the height of the sun, and the light scattered by the air is taken off (the formulas of Vermote and Tanré, 1992, which NASA's true colour pictures use too). The satellite's green band is on the blue side, so red and near infrared are mixed in, in the shares of Murata and others (2018). Then thick clouds are made white, and the brightness follows the curve of NASA's true colour pictures.
- **Night**: where there is no sunlight, the picture is that of the brightness temperature at 10.4 µm, black from 16.6 °C up and whiter the colder it is. Clouds of small water drops look colder at 3.9 µm: red comes in where they are more than 1.4 degrees colder there, and is strongest from 5.5 degrees on. Below about -21 °C, where 3.9 µm is noisy, it fades out. The grey and the red were measured on CWA's true colour picture of 2026-12-27 20:00. With the sun between the horizon and about 8.6 degrees up, the night picture turns into that of the day by and by.
- **What red means**: possible low cloud or fog, not certain. Clouds of water drops need not be low, low cloud under high cloud does not show, and dry sand can turn red too. The page explains this behind its info button, not above the picture. Without the 3.9 µm data the picture is grey only, and then a line above it says that nothing could be marked.
- **Checked (day)**: against the picture of the NOAA-21 satellite in the same minutes, 2026-12-18 13:10, on a scale of 0 to 255: the medians for clouds differ by 1 at most, the sea has about 10 more blue, and land is some 15 to 20 brighter.
- **Checked (night)**: point by point against CWA's picture of East Asia of 2026-12-27 20:00 in the area that both show, on a scale of 0 to 255: the median difference is about 1, and 88 % of the points are within 10; red covers 7 % of either picture. Only this one picture was compared.
- **Limits**: with the sun below about 12 degrees the air's light is taken off less and less, so the picture turns blue. Haze and the height of the clouds are not corrected.
- **Resolution**: for Taiwan about 0.5 km in brightness and 1 km in colour by day, and 2 km at night; for East Asia always 4 km.

### Reading and keeping the cloud pictures

NOAA's files are on the east coast of the United States. Read from East Asia, one picture took 3 to 15 seconds, and over 80 % of that was waiting for the network. So several Durable Objects share the work (`src/pictures.js`):

- **Read near the files**: some of them, near NOAA's bucket, download and unpack, and send back only the finished picture, about 1 MB at most. East Asia in true colour has 4 rows of files. Each row takes one request, two rows at a time, so no request goes over the 50 files that the free plan allows. The files are unpacked while they arrive, only the sum of each cell is kept, and one picture is made at a time, which takes little memory.
- **Kept near the visitors**: one object keeps the finished pictures of the last 25 hours and hands them out at once, whether someone has looked at them or they were read ahead.
- **Read ahead**: a cron trigger looks for a new scan every minute. When there is one, all three pictures are made; then those missing from the last day, the newest first, at most 9 in each run. It stops when nobody has looked for two days, and starts again with the next look. With `CLOUD_AHEAD` in `wrangler.toml` set to `off`, pictures are read only when someone looks.
- **East Asia in true colour by day**: about 140 MB for one picture, so it is read ahead only within an hour of someone looking at the cloud picture, and only for the last two hours; otherwise when someone chooses it.

| Download for one time | By day | At night |
|---|---|---|
| Brightness temperatures, both areas together | 5 MB | 5 MB |
| True colour, Taiwan | about 17 MB | 1 MB |
| True colour, East Asia | about 140 MB | 11 MB |

- **Usage**: reading ahead downloads about 3 GB a day from NOAA, plus East Asia in true colour while someone looks. Cloudflare's free plan has 100,000 requests and 13,000 GB-s of running time a day; the estimate is about 5,000 requests and a few hundred GB-s. The pictures kept take about 0.2 GB of the 5 GB allowed. NOAA's data are public and free.

### Protection

The data API URL is public, so it has three layers of protection:

1. **Origin check**: only requests from this site's page or origins in `ALLOWED_ORIGINS` are accepted (via `Origin`, `Sec-Fetch-Site`, `Referer`), so other sites cannot embed the API. `/api/winds` is the exception: anyone can read it, and it holds nothing but CWA's public forecasts.
2. **Rate limit**: at most 60 requests per IP per minute (`RATE_LIMIT_PER_MIN` in `wrangler.toml`); IPv6 is counted per /64 network.
3. **Cache**: parsed results are cached for 5 minutes, those with station observations for at most 1 minute (they expire together with the observations, so the waits do not add up), township lists and sunrise/sunset for 1 hour, and failed fetches for 20 seconds (3 seconds for an error of this site's own). Only existing counties, townships and stations are looked up, so each Worker instance has a ceiling on CWA traffic.

Scripts can forge headers, so the origin check only stops casual reuse; the real cap is the rate limit plus caching.

Also:

- The connector accepts at most 10 messages per request.
- The page's security policy allows only its own script to run. After changing the script in `public/index.html`, run `npm run csp`, or the tests fail.
- When a dataset, something stored on the device, something the server keeps or an outside service is added or removed, change the data sources and privacy policy in `public/index.html` with it. The tests compare the dataset codes, the items stored on the device and the outside addresses loaded by the page head; the rest has to be checked by hand.
- Cloudflare logs errors only, not request URLs or visitor IPs (`invocation_logs = false` in `wrangler.toml`).

To use Cloudflare's built-in rate limiter across data centres, uncomment the `[[ratelimits]]` lines at the end of `wrangler.toml` and push (check that your plan supports Rate Limiting first).

### GitHub Pages

The page is published at `https://mjay-atm.github.io/meteoron/`. It still gets data from the Worker, and the key stays in Cloudflare.

- When a commit on main changes `public/`, `scripts/build-pages.mjs`, `scripts/csp.mjs`, `.github/workflows/pages.yml`, `package.json` or `package-lock.json`, GitHub Actions installs the test dependencies, runs `npm test`, and publishes only if it passes. It can also be run by hand from the "Actions" page.
- The Worker URL is `WORKER_URL` in `.github/workflows/pages.yml` (origin only, without the `/mcp/` path).
- The Worker accepts cross-origin calls only from `ALLOWED_ORIGINS` in `wrangler.toml`, currently `https://mjay-atm.github.io`.
- GitHub Pages on the free plan needs a public repo. The repo holds no keys or passwords.
- The first time, set "Settings" → "Pages" → "Source" to "GitHub Actions" in the repo.

### Versioning and caching

GitHub Pages caches the page for about 10 minutes, so `scripts/build-pages.mjs` stamps a version on every publish (first 8 chars of the commit + publish time) into the page's `<meta name="app-version">` and `version.json`.

- On open, when shown again from the background, and on ↻, the page reads `version.json` bypassing caches; if the version differs, it reloads with the new `?v=` and keeps the chosen county, township, view and tab.
- It auto-reloads to the same new version at most once per 10 minutes, so stale caches right after a publish cannot cause a reload loop.
- If `version.json` cannot be read, the page keeps working. The Worker-served page has no version, so it skips this check.

### Custom domain

Using one custom domain for both the page and the Worker is recommended:

1. The domain must be managed by Cloudflare first ("Add a domain" on the Cloudflare dashboard).
2. Worker → "Settings" → "Domains & Routes" → "Add" → "Custom domain", e.g. `weather.your-domain`.
3. No code changes needed. The page and API share an origin, so the origin check passes; the connector can use the new domain too (the workers.dev URL keeps working).

If you give GitHub Pages a custom domain instead, add that URL to `ALLOWED_ORIGINS`.

### Township boundary data

The map boundaries come from the Ministry of the Interior's township boundaries (TWD97 lon/lat; Government Open Data Platform dataset 7441, used under the Open Government Data License, version 1.0), via the `towns-10t.json` converted by [taiwan-atlas](https://github.com/dkaoster/taiwan-atlas) (MIT). `scripts/build-geo.mjs` splits it by county, simplifies it and converts it to SVG paths. `p` in each file holds the factors that turn longitude and latitude into map coordinates, used to place the stations and to find the township you are in. The boundaries are simplified, so right next to a border the neighbouring township may be chosen.

Islands far from their county's mainland (e.g. Dongsha, Nansha, Diaoyutai) are not drawn; Wuqiu (Kinmen) and Dongyin (Lienchiang) go in a top-right inset; Lanyu stays in place.

To rebuild (needs topojson-client, topojson-simplify and polylabel@1):

```sh
node scripts/build-geo.mjs node_modules/taiwan-atlas/towns-10t.json public/geo
```

Then run `npm test`; if a county's bounds changed, it prints the new `GEO_BOX` for the page.

The coastlines of the cloud picture come from [Natural Earth](https://www.naturalearthdata.com/) (public domain), via `land-10m.json` in [world-atlas](https://github.com/topojson/world-atlas) (ISC), cut to the areas and simplified. The closer map of Taiwan uses the county borders above instead. To rebuild:

```sh
node scripts/build-coast.mjs node_modules/world-atlas/land-10m.json
```

### Development and tests

```sh
npm ci                   # installs the locked test and deploy tools (jsdom, wrangler); the page and Worker need neither
npm test                 # tests the API, observation archive, forecast rain, connector, Pages build and page with mocked CWA data
npm run csp              # after changing the page script, updates the security policy in public/_headers
npx wrangler dev         # runs the tests, then a local server; needs CWA_API_KEY in .dev.vars (not committed)
```

Data source: CWA Open Data Platform (F-D0047-091, F-D0047 township 3-day and week forecasts, F-C0032-001, F-C0035-015/-017/-023/-024, F-C0041-001 to -008, F-B0046-001, O-B0045-001, M-A0064, M-A0060, O-A0059-001, O-A0043-004, O-A0001-001, O-A0002-001, O-A0003-001, C-B0024-001, W-C0033-001 to -006, A-B0062-001). The cloud picture also comes from the Himawari-9 data published by NOAA (AHI-L2-FLDK-ISatSS; the satellite is JMA's), and all of its true colour look does. The 10-minute gusts of some 500 automatic stations come from CWA's QPEplus site.
