# 水波槽模擬器｜GitHub 上傳版

這一包已整理成可直接放到 GitHub Pages 的版本。

## 直接在電腦測試（Windows）

1. 先安裝 Node.js。
2. 雙擊 `start.bat`。
3. 瀏覽器會開啟 `http://localhost:8080/`。
4. 不要關閉黑色視窗；關閉後本機網頁就會停止。

也可以在資料夾內執行：

```bash
npm start
```

本專案不需要執行 `npm install`。

## 上傳 GitHub 並公開使用

1. 在 GitHub 建立一個新的 Public repository。
2. 進入 repository，選擇 **Add file → Upload files**。
3. 把本資料夾「裡面的所有檔案與資料夾」拖進去；不要只上傳外層資料夾。
4. 按 **Commit changes**。
5. 打開 **Settings → Pages**。
6. `Build and deployment` 的 Source 選 **Deploy from a branch**。
7. Branch 選 `main`，資料夾選 `/ (root)`，按 **Save**。
8. 等 GitHub 顯示公開網址後，直接開啟該網址。

## 公開版必要結構

```text
index.html
three-demo/
src/
```

`serve.js`、`start.bat` 與 `package.json` 是方便本機測試，不影響 GitHub Pages。

## 注意

程式會從 jsDelivr 載入 Three.js，因此使用時需要網路連線。
